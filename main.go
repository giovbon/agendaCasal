package main

import (
	"embed"

	"agenda/back"
)

//go:embed web
var webFS embed.FS

func main() {
	back.Run(webFS)
}
