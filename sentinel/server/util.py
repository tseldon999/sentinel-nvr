"""Small helpers."""
import ctypes
import signal


def die_with_parent():
    """preexec_fn: child gets SIGTERM if Sentinel dies, so no orphaned ffmpeg/go2rtc processes hold ports."""
    try:
        ctypes.CDLL("libc.so.6", use_errno=True).prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG
    except OSError:
        pass
