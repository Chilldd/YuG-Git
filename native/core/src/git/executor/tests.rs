#[cfg(all(test, unix))]
mod tests {
    use super::super::{GitCli, MAX_CAPTURED_STDERR_BYTES};

    #[test]
    fn run_with_stdout_limit_handles_exact_exceeded_and_large_stderr() {
        let dir = std::env::temp_dir();
        let sh = GitCli::with_program("/bin/sh");

        let exact = sh
            .run_with_stdout_limit(&dir, &["-c", "printf '12345'"], 5)
            .expect("exact stdout");
        assert!(exact.success);
        assert!(!exact.stdout_truncated);
        assert_eq!(exact.stdout, b"12345");

        let truncated = sh
            .run_with_stdout_limit(&dir, &["-c", "printf '123456'"], 5)
            .expect("truncated stdout");
        assert!(truncated.stdout_truncated);
        assert_eq!(truncated.stdout, b"12345");

        let infinite = sh
            .run_with_stdout_limit(&dir, &["-c", "yes abcdefghij"], 1024)
            .expect("infinite stream terminated early");
        assert!(infinite.stdout_truncated);
        assert_eq!(infinite.stdout.len(), 1024);

        let noisy_stderr = sh
            .run_with_stdout_limit(
                &dir,
                &[
                    "-c",
                    "dd if=/dev/zero bs=1024 count=128 2>/dev/null | tr '\\0' 'e' >&2; printf 'ok'",
                ],
                16,
            )
            .expect("large stderr drained without deadlock");
        assert!(noisy_stderr.success);
        assert!(!noisy_stderr.stdout_truncated);
        assert_eq!(noisy_stderr.stdout, b"ok");
        assert_eq!(
            noisy_stderr.stderr.len(),
            MAX_CAPTURED_STDERR_BYTES as usize
        );
    }
}

#[cfg(test)]
mod locale_env_tests {
    use std::ffi::{OsStr, OsString};
    use std::process::Command;

    use super::super::GitCli;

    fn explicit_env(command: &Command, key: &str) -> Option<Option<OsString>> {
        command
            .get_envs()
            .find(|(name, _)| *name == OsStr::new(key))
            .map(|(_, value)| value.map(OsStr::to_os_string))
    }

    #[test]
    fn build_command_fixes_english_messages_and_preserves_utf8_locale() {
        let dir = std::env::temp_dir();
        let cli = GitCli::new()
            .with_env("LC_ALL", "zh_CN.UTF-8")
            .with_env("LC_CTYPE", "zh_CN.UTF-8")
            .with_env("LANG", "zh_CN.UTF-8")
            .with_env("LANGUAGE", "zh_CN")
            .with_env("LC_MESSAGES", "zh_CN.UTF-8");
        let extra_env = [("LC_ALL", "fr_FR.UTF-8"), ("LANGUAGE", "fr")];
        let command = cli
            .build_command(&dir, &["status"], false, &extra_env)
            .expect("build command");

        assert_eq!(explicit_env(&command, "LC_ALL"), Some(None));
        assert_eq!(
            explicit_env(&command, "LC_MESSAGES"),
            Some(Some(OsString::from("C")))
        );
        assert_eq!(
            explicit_env(&command, "LANGUAGE"),
            Some(Some(OsString::from("C")))
        );
        assert_eq!(
            explicit_env(&command, "LC_CTYPE"),
            Some(Some(OsString::from("zh_CN.UTF-8")))
        );
        assert_eq!(
            explicit_env(&command, "LANG"),
            Some(Some(OsString::from("zh_CN.UTF-8")))
        );
    }
}
