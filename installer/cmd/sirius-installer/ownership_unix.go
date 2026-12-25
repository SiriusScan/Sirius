//go:build unix

package main

import (
	"os"
	"path/filepath"
	"syscall"
)

const containerRuntimeGID = 1001

func isRunningAsRoot() bool {
	return os.Geteuid() == 0
}

func isRunningAsContainerGID() bool {
	return os.Getegid() == containerRuntimeGID
}

// workspaceOwner returns the UID/GID owning the directory containing outputPath.
// When the installer runs as root inside Docker (e.g. /workspace bind-mounted
// from a host user checkout), this allows restoring ownership to the host user.
func workspaceOwner(outputPath string) (uid, gid int, ok bool) {
	abs, err := filepath.Abs(outputPath)
	if err != nil {
		return 0, 0, false
	}
	dir := filepath.Dir(abs)
	info, err := os.Stat(dir)
	if err != nil {
		return 0, 0, false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st == nil {
		return 0, 0, false
	}
	return int(st.Uid), int(st.Gid), true
}

func chownPath(path string, uid, gid int) error {
	return os.Chown(path, uid, gid)
}

// containerCanRead reports whether a container process with UID and GID
// containerRuntimeGID can read the file.
func containerCanRead(info os.FileInfo) bool {
	mode := info.Mode().Perm()
	if st, ok := info.Sys().(*syscall.Stat_t); ok && st != nil {
		switch {
		case st.Uid == containerRuntimeGID:
			return mode&0o400 != 0
		case st.Gid == containerRuntimeGID:
			return mode&0o040 != 0
		}
	}
	return mode&0o004 != 0
}
