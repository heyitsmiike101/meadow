package main

import (
	"bytes"
	"errors"
	"fmt"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Encoding is the on-disk character encoding of a document.
type Encoding int

const (
	UTF8 Encoding = iota
	UTF16LE
	UTF16BE
	Windows1252
)

func (e Encoding) String() string {
	return [...]string{"UTF-8", "UTF-16 LE", "UTF-16 BE", "Windows-1252"}[e]
}

// Format is everything needed to write edited text back the way the file was.
type Format struct {
	Enc Encoding
	BOM bool
	// lines and eols describe the content last decoded or written:
	// eols[i] ends lines[i]; the last line has no ending, so len(eols) == len(lines)-1.
	lines []string
	eols  []string
}

var (
	bomUTF8    = []byte{0xEF, 0xBB, 0xBF}
	bomUTF16LE = []byte{0xFF, 0xFE}
	bomUTF16BE = []byte{0xFE, 0xFF}
)

// cp1252High maps bytes 0x80-0x9F. The five bytes Windows-1252 leaves undefined
// map to the C1 control with the same value, so every byte round-trips.
var cp1252High = [32]rune{
	0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
	0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F,
	0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
	0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
}

var cp1252Reverse = func() map[rune]byte {
	m := make(map[rune]byte, 32)
	for i, r := range cp1252High {
		m[r] = byte(0x80 + i)
	}
	return m
}()

// Decode turns file bytes into text that uses only \n and has no BOM.
// A non-empty readOnly reason means the text cannot be safely written back.
func Decode(data []byte) (text string, f Format, readOnly string) {
	var s string
	switch {
	case bytes.HasPrefix(data, bomUTF8):
		f.Enc, f.BOM = UTF8, true
		body := data[len(bomUTF8):]
		s = string(body)
		if !utf8.Valid(body) {
			s = strings.ToValidUTF8(s, "\uFFFD")
			readOnly = "This file is marked as UTF-8 but contains invalid bytes, so it was opened read-only."
		}
	case bytes.HasPrefix(data, bomUTF16LE), bytes.HasPrefix(data, bomUTF16BE):
		f.Enc, f.BOM = UTF16LE, true
		if data[0] == 0xFE {
			f.Enc = UTF16BE
		}
		var ok bool
		if s, ok = decodeUTF16(data[2:], f.Enc == UTF16BE); !ok {
			readOnly = "This file is not valid UTF-16, so it was opened read-only."
		}
	case utf8.Valid(data):
		f.Enc = UTF8
		s = string(data)
	default:
		f.Enc = Windows1252
		var b strings.Builder
		b.Grow(len(data) + len(data)/8)
		for _, c := range data {
			if c >= 0x80 && c <= 0x9F {
				b.WriteRune(cp1252High[c-0x80])
			} else {
				b.WriteRune(rune(c))
			}
		}
		s = b.String()
	}
	if readOnly == "" && strings.IndexByte(s, 0) >= 0 {
		readOnly = "This looks like a binary file, so it was opened read-only."
	}
	f.lines, f.eols = splitLines(s)
	return strings.Join(f.lines, "\n"), f, readOnly
}

func decodeUTF16(b []byte, bigEndian bool) (string, bool) {
	ok := len(b)%2 == 0
	units := make([]uint16, len(b)/2)
	for i := range units {
		if bigEndian {
			units[i] = uint16(b[2*i])<<8 | uint16(b[2*i+1])
		} else {
			units[i] = uint16(b[2*i+1])<<8 | uint16(b[2*i])
		}
	}
	for i := 0; i < len(units); i++ {
		switch u := units[i]; {
		case u >= 0xD800 && u < 0xDC00 && i+1 < len(units) && units[i+1] >= 0xDC00 && units[i+1] < 0xE000:
			i++
		case u >= 0xD800 && u < 0xE000:
			ok = false // unpaired surrogate
		}
	}
	return string(utf16.Decode(units)), ok
}

// splitLines splits on CRLF, LF and lone CR, keeping each ending.
func splitLines(s string) (lines, eols []string) {
	for {
		i := strings.IndexAny(s, "\r\n")
		if i < 0 {
			return append(lines, s), eols
		}
		n := 1
		if s[i] == '\r' && i+1 < len(s) && s[i+1] == '\n' {
			n = 2
		}
		lines = append(lines, s[:i])
		eols = append(eols, s[i:i+n])
		s = s[i+n:]
	}
}

func dominantEOL(eols []string) string {
	count := map[string]int{}
	best := ""
	for _, e := range eols {
		count[e]++
	}
	for _, e := range eols { // first seen wins a tie
		if best == "" || count[e] > count[best] {
			best = e
		}
	}
	if best == "" {
		return "\n"
	}
	return best
}

// UnencodableError means the file's encoding cannot hold some of the new characters.
type UnencodableError struct {
	Enc   Encoding
	Chars []rune
}

func (e *UnencodableError) Error() string {
	q := make([]string, len(e.Chars))
	for i, r := range e.Chars {
		q[i] = fmt.Sprintf("%q (U+%04X)", r, r)
	}
	return fmt.Sprintf("Not saved: this file is %s, which cannot hold %s. Use Save As to write it as UTF-8 and keep every character.",
		e.Enc, strings.Join(q, ", "))
}

// Encode turns edited text back into bytes in format f. It returns the format
// describing the new content, to be used as the base for the next save.
func Encode(text string, f Format) ([]byte, Format, error) {
	if !utf8.ValidString(text) {
		return nil, f, errors.New("the text is not valid Unicode")
	}
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(text, "\n")
	n, m := len(f.lines), len(lines)
	p := 0
	for p < n && p < m && f.lines[p] == lines[p] {
		p++
	}
	s := 0
	for s < n-p && s < m-p && f.lines[n-1-s] == lines[m-1-s] {
		s++
	}
	dom := dominantEOL(f.eols)
	eols := make([]string, m-1)
	var out strings.Builder
	out.Grow(len(text) + m)
	for j, line := range lines {
		out.WriteString(line)
		if j == m-1 {
			break
		}
		e := dom
		if j < p {
			if j < len(f.eols) {
				e = f.eols[j]
			}
		} else if j >= m-s {
			if k := n - (m - j); k < len(f.eols) {
				e = f.eols[k]
			}
		}
		// A lone CR followed by an empty LF line would read back as one CRLF.
		if e == "\n" && line == "" && j > 0 && eols[j-1] == "\r" {
			e = "\r\n"
		}
		eols[j] = e
		out.WriteString(e)
	}
	data, err := encodeChars(out.String(), f)
	if err != nil {
		return nil, f, err
	}
	return data, Format{Enc: f.Enc, BOM: f.BOM, lines: lines, eols: eols}, nil
}

func encodeChars(s string, f Format) ([]byte, error) {
	var out []byte
	switch f.Enc {
	case UTF8:
		if f.BOM {
			out = append(out, bomUTF8...)
		}
		return append(out, s...), nil
	case UTF16LE, UTF16BE:
		units := utf16.Encode([]rune(s))
		out = make([]byte, 0, 2*len(units)+2)
		big := f.Enc == UTF16BE
		if f.BOM {
			if big {
				out = append(out, bomUTF16BE...)
			} else {
				out = append(out, bomUTF16LE...)
			}
		}
		for _, u := range units {
			if big {
				out = append(out, byte(u>>8), byte(u))
			} else {
				out = append(out, byte(u), byte(u>>8))
			}
		}
		return out, nil
	}
	out = make([]byte, 0, len(s))
	var bad []rune
	seen := map[rune]bool{}
	for _, r := range s {
		if r < 0x80 || (r >= 0xA0 && r <= 0xFF) {
			out = append(out, byte(r))
		} else if b, ok := cp1252Reverse[r]; ok {
			out = append(out, b)
		} else if !seen[r] && len(bad) < 5 {
			seen[r] = true
			bad = append(bad, r)
		}
	}
	if bad != nil {
		return nil, &UnencodableError{Enc: f.Enc, Chars: bad}
	}
	return out, nil
}
