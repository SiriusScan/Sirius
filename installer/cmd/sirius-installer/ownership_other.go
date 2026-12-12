//go:build !unix

package main

const containerRuntimeGID = 1001

func isRunningAsRoot() bool {
	return false
}

func isRunningAsContainerGID() bool {
	return true
}

func workspaceOwner(string) (uid, gid int, ok bool) {
	return 0, 0, false
}

func chownPath(string, int, int) error {
	return nil
}
