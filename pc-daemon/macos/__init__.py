"""The Mac platform layer: what WindowsOS, Windows media sessions, DPAPI and the Edge launcher do
on Windows, done the macOS way. The agent, service, relay client and contract are shared.

Every module keeps its decisions in pure functions (tested on any OS) and imports PyObjC lazily,
inside the calls that need it, so importing this package never fails off a Mac.
"""
