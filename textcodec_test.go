package main

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestCodecRoundTrip(t *testing.T) {
	t.Parallel()
	allBytes := make([]byte, 255)
	for i := range allBytes {
		allBytes[i] = byte(i + 1)
	}
	cases := []struct {
		name     string
		data     []byte
		text     string
		enc      Encoding
		bom      bool
		readOnly bool
	}{
		{"empty", nil, "", UTF8, false, false},
		{"lf", []byte("a\nb\n"), "a\nb\n", UTF8, false, false},
		{"crlf", []byte("a\r\nb"), "a\nb", UTF8, false, false},
		{"mixed", []byte("a\r\nb\nc\rd\r\r\n"), "a\nb\nc\nd\n\n", UTF8, false, false},
		{"utf8 bom", []byte("\xEF\xBB\xBFhé\r\n"), "hé\n", UTF8, true, false},
		{"utf16le", []byte("\xFF\xFEa\x00\r\x00\n\x00\x3d\xd8\x00\xde"), "a\n😀", UTF16LE, true, false},
		{"utf16be", []byte("\xFE\xFF\x00a\x00\n"), "a\n", UTF16BE, true, false},
		{"1252", []byte("caf\xE9 \x93x\x94 \x81\x8D\x8F\x90\x9D"), "café “x” \u0081\u008D\u008F\u0090\u009D", Windows1252, false, false},
		{"utf16 odd", []byte("\xFF\xFEa\x00b"), "a", UTF16LE, true, true},
		{"utf16 lone surrogate", []byte("\xFF\xFE\x00\xd8"), "\uFFFD", UTF16LE, true, true},
		{"bad utf8 after bom", []byte("\xEF\xBB\xBFa\xFF"), "a\uFFFD", UTF8, true, true},
		{"binary", []byte("a\x00b"), "a\x00b", UTF8, false, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			text, f, ro := Decode(c.data)
			if text != c.text || f.Enc != c.enc || f.BOM != c.bom || (ro != "") != c.readOnly {
				t.Fatalf("got %q %v bom=%v ro=%q", text, f.Enc, f.BOM, ro)
			}
			if c.readOnly {
				return
			}
			out, _, err := Encode(text, f)
			if err != nil || !bytes.Equal(out, c.data) {
				t.Fatalf("round trip %q err %v", out, err)
			}
		})
	}
	text, f, _ := Decode(allBytes)
	if out, _, err := Encode(text, f); err != nil || !bytes.Equal(out, allBytes) {
		t.Fatalf("all bytes: %v", err)
	}
}

func TestEncodeKeepsLineEndings(t *testing.T) {
	t.Parallel()
	cases := []struct{ name, old, new, want string }{
		{"edit keeps crlf", "a\r\nb\r\nc\r\n", "a\nB\nc\n", "a\r\nB\r\nc\r\n"},
		{"mixed untouched keep theirs", "a\nb\r\nc\r\nd\r\ne\n", "a\nb\nX\nd\ne\n", "a\nb\r\nX\r\nd\r\ne\n"},
		{"insert uses dominant", "a\r\nb\nc\n", "a\nnew\nb\nc\n", "a\r\nnew\nb\nc\n"},
		{"suffix keeps theirs", "a\nb\nc\r\nd", "a\nc\nd", "a\nc\r\nd"},
		{"append without final newline", "a\r\nb", "a\nb\nc", "a\r\nb\r\nc"},
		{"add final newline", "a\r\nb", "a\nb\n", "a\r\nb\r\n"},
		{"remove final newline", "a\r\nb\r\n", "a\nb", "a\r\nb"},
		{"crlf input normalised", "a\nb\n", "a\r\nb\r\n", "a\nb\n"},
		{"cr then empty lf line", "a\rb\nc\n", "a\n\nc\n", "a\r\r\nc\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			_, f, _ := Decode([]byte(c.old))
			out, next, err := Encode(c.new, f)
			if err != nil || string(out) != c.want {
				t.Fatalf("got %q want %q (%v)", out, c.want, err)
			}
			want := strings.ReplaceAll(c.new, "\r\n", "\n")
			if text, _, _ := Decode(out); text != want {
				t.Fatalf("reads back %q want %q", text, want)
			}
			if again, _, _ := Encode(c.new, next); !bytes.Equal(again, out) {
				t.Fatalf("second save changed bytes: %q", again)
			}
		})
	}
}

func TestEncodeUnencodable(t *testing.T) {
	t.Parallel()
	_, f, _ := Decode([]byte("caf\xE9"))
	_, _, err := Encode("café 😀 ☐", f)
	var u *UnencodableError
	if !errors.As(err, &u) || len(u.Chars) != 2 || !strings.Contains(err.Error(), "UTF-8") {
		t.Fatalf("got %v", err)
	}
}

func FuzzCodec(f *testing.F) {
	for _, s := range []string{"", "a\r\nb\n", "\xEF\xBB\xBFx", "\xFF\xFEa\x00", "\xFE\xFF\x00a", "\x81\x9D\r\r\n\n", "a\x00"} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		text, format, ro := Decode(data)
		if strings.ContainsRune(text, '\r') {
			t.Fatalf("CR in text from %q", data)
		}
		if ro != "" {
			return
		}
		out, _, err := Encode(text, format)
		if err != nil || !bytes.Equal(out, data) {
			t.Fatalf("%q -> %q (%v)", data, out, err)
		}
		edited := "x\n" + text + "\n\ny"
		out, _, err = Encode(edited, format)
		if err != nil {
			t.Fatal(err)
		}
		// A BOM-less file may legitimately be detected differently after an edit.
		if back, g, _ := Decode(out); g.Enc == format.Enc && g.BOM == format.BOM && back != edited {
			t.Fatalf("edit of %q reads back %q want %q", data, back, edited)
		}
	})
}
