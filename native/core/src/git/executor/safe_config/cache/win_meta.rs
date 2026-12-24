use std::ffi::c_void;
use std::fs::File;
use std::mem::MaybeUninit;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, RawHandle};
use std::path::Path;
use std::time::{Duration, SystemTime};

type Handle = *mut c_void;
const INVALID_HANDLE_VALUE: Handle = (-1_isize) as Handle;
const FILE_READ_ATTRIBUTES: u32 = 0x0000_0080;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const FILE_SHARE_DELETE: u32 = 0x0000_0004;
const OPEN_EXISTING: u32 = 3;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
const FILE_ATTRIBUTE_DEVICE: u32 = 0x0000_0040;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_BASIC_INFO_CLASS: i32 = 0;
// Windows FILETIME 纪元（1601-01-01）到 Unix 纪元（1970-01-01）的 100ns 刻度差。
const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;

#[repr(C)]
struct FileTime {
    dw_low_date_time: u32,
    dw_high_date_time: u32,
}

#[repr(C)]
struct ByHandleFileInformation {
    dw_file_attributes: u32,
    ft_creation_time: FileTime,
    ft_last_access_time: FileTime,
    ft_last_write_time: FileTime,
    dw_volume_serial_number: u32,
    n_file_size_high: u32,
    n_file_size_low: u32,
    n_number_of_links: u32,
    n_file_index_high: u32,
    n_file_index_low: u32,
}

#[repr(C)]
struct FileBasicInfo {
    creation_time: i64,
    last_access_time: i64,
    last_write_time: i64,
    change_time: i64,
    file_attributes: u32,
}

extern "system" {
    fn CreateFileW(
        lp_file_name: *const u16,
        dw_desired_access: u32,
        dw_share_mode: u32,
        lp_security_attributes: *mut c_void,
        dw_creation_disposition: u32,
        dw_flags_and_attributes: u32,
        h_template_file: Handle,
    ) -> Handle;
    fn CloseHandle(h_object: Handle) -> i32;
    fn GetFileInformationByHandle(
        h_file: Handle,
        lp_file_information: *mut ByHandleFileInformation,
    ) -> i32;
    fn GetFileInformationByHandleEx(
        h_file: Handle,
        file_information_class: i32,
        lp_file_information: *mut c_void,
        dw_buffer_size: u32,
    ) -> i32;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct WinFileMetaStamp {
    volume_serial: u32,
    file_index: u64,
    len: u64,
    creation_time: i64,
    last_write_time: i64,
    change_time: i64,
    is_regular_file: bool,
    trusted: bool,
}

impl WinFileMetaStamp {
    fn from_handle(handle: RawHandle) -> Option<Self> {
        let h = handle as Handle;
        let mut info = MaybeUninit::<ByHandleFileInformation>::uninit();
        if unsafe { GetFileInformationByHandle(h, info.as_mut_ptr()) } == 0 {
            return None;
        }
        let info = unsafe { info.assume_init() };

        let mut basic = MaybeUninit::<FileBasicInfo>::uninit();
        let ok_basic = unsafe {
            GetFileInformationByHandleEx(
                h,
                FILE_BASIC_INFO_CLASS,
                basic.as_mut_ptr().cast::<c_void>(),
                std::mem::size_of::<FileBasicInfo>() as u32,
            )
        };
        if ok_basic == 0 {
            return None;
        }
        let basic = unsafe { basic.assume_init() };

        let file_index =
            (u64::from(info.n_file_index_high) << 32) | u64::from(info.n_file_index_low);
        let len = (u64::from(info.n_file_size_high) << 32) | u64::from(info.n_file_size_low);
        let is_regular_file =
            (info.dw_file_attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_DEVICE)) == 0;
        // 仅在文件系统提供有效卷序列号、文件索引与 NTFS ChangeTime 时启用元数据快路径；
        // FAT32 或不支持独立 ChangeTime 的网络文件系统自动回退至内容哈希。
        let trusted = is_regular_file
            && info.dw_volume_serial_number != 0
            && file_index != 0
            && basic.change_time > WINDOWS_TO_UNIX_EPOCH_100NS;
        Some(Self {
            volume_serial: info.dw_volume_serial_number,
            file_index,
            len,
            creation_time: basic.creation_time,
            last_write_time: basic.last_write_time,
            change_time: basic.change_time,
            is_regular_file,
            trusted,
        })
    }

    pub(super) fn from_file(file: &File) -> Option<Self> {
        Self::from_handle(file.as_raw_handle())
    }

    pub(super) fn from_path(path: &Path) -> Option<Self> {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null_mut(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_BACKUP_SEMANTICS,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return None;
        }
        let stamp = Self::from_handle(handle as RawHandle);
        unsafe {
            CloseHandle(handle);
        }
        stamp
    }

    pub(super) fn is_trusted(&self) -> bool {
        self.trusted
    }

    pub(super) fn len(&self) -> u64 {
        self.len
    }

    pub(super) fn is_regular_file(&self) -> bool {
        self.is_regular_file
    }

    pub(super) fn racy_until(&self) -> Option<SystemTime> {
        if !self.trusted {
            return None;
        }
        let ticks_since_unix = self.change_time.checked_sub(WINDOWS_TO_UNIX_EPOCH_100NS)?;
        if ticks_since_unix < 0 {
            return None;
        }
        let secs = (ticks_since_unix / 10_000_000) as u64;
        let subsec_100ns = (ticks_since_unix % 10_000_000) as u32;
        let nanos = subsec_100ns * 100;
        let window = if subsec_100ns != 0 {
            Duration::from_millis(50)
        } else {
            Duration::from_secs(2)
        };
        SystemTime::UNIX_EPOCH
            .checked_add(Duration::new(secs, nanos))?
            .checked_add(window)
    }
}
