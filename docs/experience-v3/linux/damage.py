"""Observe the X11 server's raw damage rectangles on a dedicated 1280x800 app display."""
import ctypes as C,sys
x=C.CDLL('libX11.so.6')
damage=C.CDLL('libXdamage.so.1')
x.XOpenDisplay.restype=C.c_void_p
d=C.c_void_p(x.XOpenDisplay(None))
assert d
root=x.XDefaultRootWindow(d)
event,error=C.c_int(),C.c_int()
assert damage.XDamageQueryExtension(d,C.byref(event),C.byref(error))
damage.XDamageCreate(d,root,0)
class Box(C.Structure):
    _fields_=[(k,C.c_short) for k in ('x','y','width','height')]
class Event(C.Structure):
    _fields_=[('type',C.c_int),('serial',C.c_ulong),('sent',C.c_int),('display',C.c_void_p),('drawable',C.c_ulong),('damage',C.c_ulong),('level',C.c_int),('more',C.c_int),('time',C.c_ulong),('area',Box),('geometry',Box),('pad',C.c_long*24)]
e=Event()
while True:
    x.XNextEvent(d,C.byref(e))
    if e.type==event.value:
        b=e.area
        print(e.time,b.x,b.y,b.width,b.height,flush=True)
