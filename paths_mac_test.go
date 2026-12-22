package main

import (
	"slices"
	"testing"
)

func TestResolveMac(t *testing.T) {
	t.Parallel()
	const doc = "/Users/a/notes"
	for _, c := range []struct{ ref, doc, want string }{
		{"b.md", doc, doc + "/b.md"},
		{"./sub%20dir/b.md#part", doc, doc + "/sub dir/b.md"},
		{"c%23.md?x", doc, doc + "/c#.md"},
		{"100%.png", doc, doc + "/100%.png"},
		{`a\b.md`, doc, doc + `/a\b.md`},
		{"../../x.md", doc, "/Users/x.md"},
		{"~/x.md", doc, doc + "/~/x.md"},
		{"/tmp/x.md", doc, "/tmp/x.md"},
		{"/tmp/x.md", "", "/tmp/x.md"},
		{"file:///tmp/a%20b.md", doc, "/tmp/a b.md"},
		{"file://localhost/tmp/x.md", doc, "/tmp/x.md"},
		{"/Volumes/USB/x.md", "/Volumes/USB/n", "/Volumes/USB/x.md"},
		{"x.md", "/volumes/usb", "/volumes/usb/x.md"},
		{"/network-notes/x.md", doc, "/network-notes/x.md"},
		// refused
		{"b.md", "", ""},
		{"/dev/zero", doc, ""},
		{"../../../dev/disk0", doc, ""},
		{"/net/host/share", doc, ""},
		{"/NET/host/share", doc, ""},
		{"/Network/Servers/x", doc, ""},
		{"/System/Volumes/Data/x", doc, ""},
		{"/.vol/1/2", doc, ""},
		{"/Volumes/Share/x.md", doc, ""},
		{"/Volumes/Share/x.md", "/Volumes/USB", ""},
		{"../Share/x.md", "/Volumes/USB", ""},
		{"//server/share/a.md", doc, ""},
		{"%2F%2Fserver/share", doc, ""},
		{"file://server/share/a.md", doc, ""},
		{"file:////server/share/a.md", doc, ""},
		{"file:a.md", doc, ""},
		{"a%00.md", doc, ""},
		{"a%0A.md", doc, ""},
	} {
		got, err := resolveMac(c.ref, c.doc)
		if got != c.want || (err == nil) != (c.want != "") {
			t.Errorf("%q in %q: %q %v", c.ref, c.doc, got, err)
		}
	}
}

func TestSpawnCommand(t *testing.T) {
	t.Parallel()
	app := "/Users/a/Applications/Meadow.app"
	name, args := spawnCommand(app+"/Contents/MacOS/Meadow", "/n/a b.md")
	if name != "/usr/bin/open" || !slices.Equal(args, []string{"-n", "-a", app, "--args", "/n/a b.md"}) {
		t.Fatal(name, args)
	}
	for _, exe := range []string{"/tmp/Meadow", "/tmp/x/Contents/MacOS/Meadow"} {
		if name, args := spawnCommand(exe, "/n/a.md"); name != exe || !slices.Equal(args, []string{"/n/a.md"}) {
			t.Fatal(name, args)
		}
	}
}
