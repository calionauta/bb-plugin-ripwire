// go-imports prints the import paths of Go files using the standard go/parser.
// It is invoked by the plugin with `go run`; it uses no module dependencies.
package main

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"os"
	"strconv"
)

type request struct {
	Files []string `json:"files"`
}

type response struct {
	Imports map[string][]string `json:"imports"`
	Errors  map[string]string   `json:"errors"`
}

func main() {
	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		os.Stderr.WriteString("go-imports: " + err.Error() + "\n")
		os.Exit(2)
	}
	resp := response{
		Imports: make(map[string][]string, len(req.Files)),
		Errors:  make(map[string]string),
	}
	fset := token.NewFileSet()
	for _, file := range req.Files {
		imports := make([]string, 0)
		seen := make(map[string]struct{})
		ast, err := parser.ParseFile(fset, file, nil, parser.ImportsOnly)
		if ast != nil {
			for _, spec := range ast.Imports {
				path, uerr := strconv.Unquote(spec.Path.Value)
				if uerr != nil {
					continue
				}
				if _, ok := seen[path]; ok {
					continue
				}
				seen[path] = struct{}{}
				imports = append(imports, path)
			}
		}
		if err != nil {
			resp.Errors[file] = err.Error()
		}
		resp.Imports[file] = imports
	}
	if err := json.NewEncoder(os.Stdout).Encode(resp); err != nil {
		os.Stderr.WriteString("go-imports: " + err.Error() + "\n")
		os.Exit(2)
	}
}
