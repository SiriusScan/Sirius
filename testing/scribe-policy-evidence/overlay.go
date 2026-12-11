// Command overlay adds observation hooks to the pinned responder tests and the
// MySQL greeting timestamp. It writes new files into a disposable directory.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"log"
	"os"
	"path/filepath"
)

const fixedClock = `time.Date(2026, time.December, 11, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)`

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func parse(path string) (*token.FileSet, *ast.File) {
	files := token.NewFileSet()
	file, err := parser.ParseFile(files, path, nil, parser.ParseComments)
	must(err)
	return files, file
}

func body(file *ast.File, name string) *ast.BlockStmt {
	for _, decl := range file.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Name.Name == name {
			return fn.Body
		}
	}
	log.Fatalf("function %s no longer exists", name)
	return nil
}

func statements(src string) []ast.Stmt {
	_, file := parseString("package scan\nfunc hook() {\n" + src + "\n}")
	return body(file, "hook").List
}

func parseString(src string) (*token.FileSet, *ast.File) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "", src, 0)
	must(err)
	return fset, file
}

func afterAssignment(block *ast.BlockStmt, name, hook string) {
	matches := 0
	var updated []ast.Stmt
	for _, stmt := range block.List {
		updated = append(updated, stmt)
		if assign, ok := stmt.(*ast.AssignStmt); ok {
			for _, lhs := range assign.Lhs {
				if ident, ok := lhs.(*ast.Ident); ok && ident.Name == name {
					matches++
					updated = append(updated, statements(hook)...)
				}
			}
		}
	}
	if matches != 1 {
		log.Fatalf("expected one assignment to %s, found %d", name, matches)
	}
	block.List = updated
}

func mysqlTest(block *ast.BlockStmt) {
	guards, captures := 0, 0
	ast.Inspect(block, func(node ast.Node) bool {
		switch n := node.(type) {
		case *ast.IfStmt:
			assign, ok := n.Init.(*ast.AssignStmt)
			if ok && len(assign.Lhs) == 1 {
				if ident, ok := assign.Lhs[0].(*ast.Ident); ok && ident.Name == "today" {
					guards++
					expr, err := parser.ParseExpr("evidenceClock[:10]")
					must(err)
					assign.Rhs = []ast.Expr{expr}
				}
			}
		case *ast.FuncLit:
			if n.Type.Params.NumFields() != 2 {
				break
			}
			first := n.Type.Params.List[0]
			sel, ok := first.Type.(*ast.SelectorExpr)
			if ok && sel.Sel.Name == "ResponseWriter" {
				captures++
				n.Body.List = append(statements(`
					if err := writeEvidenceReport(t, "mysql", r); err != nil {
						t.Error(err)
						http.Error(w, err.Error(), http.StatusBadRequest)
						return
					}`), n.Body.List...)
			}
		}
		return true
	})
	if guards != 1 || captures != 1 {
		log.Fatalf("MySQL responder suite changed: guards=%d capture handlers=%d", guards, captures)
	}
}

func mysqlClock(block *ast.BlockStmt) {
	matches := 0
	ast.Inspect(block, func(node ast.Node) bool {
		if pair, ok := node.(*ast.KeyValueExpr); ok {
			if key, ok := pair.Key.(*ast.BasicLit); ok && key.Value == `"observed_at"` {
				matches++
				clock, err := parser.ParseExpr(fixedClock)
				must(err)
				pair.Value = clock
			}
		}
		return true
	})
	if matches != 1 {
		log.Fatalf("MySQL greeting clock fields: %d", matches)
	}
}

func writeGo(fset *token.FileSet, file *ast.File, path string) {
	var output bytes.Buffer
	must(format.Node(&output, fset, file))
	must(os.WriteFile(path, output.Bytes(), 0600))
}

func main() {
	if len(os.Args) != 6 {
		log.Fatal("usage: overlay mysql|tls|smb SCANNER CATALOG FIXTURE OUTPUT")
	}
	phase, scanner, catalog, fixture, out := os.Args[1], os.Args[2], os.Args[3], os.Args[4], os.Args[5]
	must(os.MkdirAll(out, 0700))
	scanDir := filepath.Join(scanner, "internal", "scan")
	replace := map[string]string{
		filepath.Join(scanDir, "zz_policy_evidence_capture_test.go"): filepath.Join(fixture, "capture_test.go.fixture"),
	}
	dest := filepath.Join(scanDir, "zz_policy_evidence_responder_test.go")
	var fset *token.FileSet
	var file *ast.File
	switch phase {
	case "mysql":
		dest = filepath.Join(scanDir, "mysql_greeting_test.go")
		fset, file = parse(dest)
		mysqlTest(body(file, "TestMySQLGreetingSourceAndAdmission"))
		source := filepath.Join(scanner, "internal/scribe/mysql_greeting.go")
		clockSet, clockFile := parse(source)
		mysqlClock(body(clockFile, "readMySQLGreeting"))
		clockOut := filepath.Join(out, "mysql_greeting.go")
		writeGo(clockSet, clockFile, clockOut)
		replace[source] = clockOut
	case "tls":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/tls-negotiation/tls_negotiation_profile_test.go"))
		block := body(file, "TestTLSNegotiationCommunityProfileAdmissionEndToEnd")
		afterAssignment(block, "recs10", `if err == nil { captureEvidence(t, "tls10", ip10, recs10, port10) }`)
		afterAssignment(block, "recs11", `if err == nil { captureEvidence(t, "tls11", ip11, recs11, port11) }`)
	case "smb":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/smb-negotiate/smb_profile_policy_test.go"))
		block := body(file, "TestRegisteredSMBNegotiateCommunityProfilePolicyArgs")
		afterAssignment(block, "records", `if err == nil { captureEvidence(t, "smb", facts.IP, records, 0) }`)
	default:
		log.Fatalf("unknown scanner phase %s", phase)
	}
	output := filepath.Join(out, "responder_test.go")
	writeGo(fset, file, output)
	replace[dest] = output
	must(json.NewEncoder(os.Stdout).Encode(struct{ Replace map[string]string }{replace}))
	fmt.Fprintln(os.Stderr, "Prepared scanner overlay for", phase)
}
