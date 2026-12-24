package main

import "os/exec"

// junction works without the privilege a symbolic link needs.
func junction(link, target string) bool {
	return exec.Command("cmd", "/c", "mklink", "/J", link, target).Run() == nil
}
