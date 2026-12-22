//go:build ignore

// Draws the Meadow icon (dark rounded square, green "M↓") and writes
// build/appicon.png and build/windows/icon.ico. Run from the project root:
//
//	go run build/icongen/main.go
package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
)

type pt struct{ x, y float64 }

// The mark, on a 256x256 canvas.
var shapes = [][]pt{
	// M
	{{38, 176}, {38, 80}, {62, 80}, {88, 112}, {114, 80}, {138, 80}, {138, 176}, {114, 176}, {114, 118}, {88, 150}, {62, 118}, {62, 176}},
	// down arrow
	{{171, 80}, {197, 80}, {197, 128}, {220, 128}, {184, 178}, {148, 128}, {171, 128}},
}

func inside(p pt, poly []pt) bool {
	in := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		a, b := poly[i], poly[j]
		if (a.y > p.y) != (b.y > p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x {
			in = !in
		}
	}
	return in
}

func inSquare(p pt) bool {
	const lo, hi, r = 8.0, 248.0, 52.0
	cx := math.Max(lo+r, math.Min(p.x, hi-r))
	cy := math.Max(lo+r, math.Min(p.y, hi-r))
	return math.Hypot(p.x-cx, p.y-cy) <= r
}

func draw(size int) []byte {
	bg, fg := [3]float64{0x1a, 0x1b, 0x1f}, [3]float64{0x1d, 0xb9, 0x54}
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	const n = 6 // samples per pixel side
	for y := range size {
		for x := range size {
			var sum [3]float64
			hits := 0
			for sy := range n {
				for sx := range n {
					p := pt{(float64(x) + (float64(sx)+.5)/n) * 256 / float64(size), (float64(y) + (float64(sy)+.5)/n) * 256 / float64(size)}
					if !inSquare(p) {
						continue
					}
					c := bg
					for _, s := range shapes {
						if inside(p, s) {
							c = fg
						}
					}
					for i := range 3 {
						sum[i] += c[i]
					}
					hits++
				}
			}
			if hits > 0 {
				h := float64(hits)
				img.SetNRGBA(x, y, color.NRGBA{uint8(sum[0]/h + .5), uint8(sum[1]/h + .5), uint8(sum[2]/h + .5), uint8(255*h/(n*n) + .5)})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

func main() {
	sizes := []int{16, 20, 24, 32, 40, 48, 64, 128, 256}
	var images [][]byte
	for _, s := range sizes {
		images = append(images, draw(s))
	}
	var ico bytes.Buffer
	le := binary.LittleEndian
	binary.Write(&ico, le, [3]uint16{0, 1, uint16(len(sizes))})
	offset := 6 + 16*len(sizes)
	for i, s := range sizes {
		binary.Write(&ico, le, struct {
			W, H, Colours, Reserved byte
			Planes, Bits            uint16
			Size, Offset            uint32
		}{byte(s % 256), byte(s % 256), 0, 0, 1, 32, uint32(len(images[i])), uint32(offset)})
		offset += len(images[i])
	}
	for _, img := range images {
		ico.Write(img)
	}
	must(os.MkdirAll("build/windows", 0o755))
	must(os.WriteFile("build/windows/icon.ico", ico.Bytes(), 0o644))
	must(os.WriteFile("build/appicon.png", draw(1024), 0o644))
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
