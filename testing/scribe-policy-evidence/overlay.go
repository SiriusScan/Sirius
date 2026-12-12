// Command overlay adds observation hooks to the pinned responder tests and the
// lifecycle observation clocks. It writes new files into a disposable directory.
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
		if fn, ok := decl.(*ast.FuncDecl); ok && (fn.Recv == nil && fn.Name.Name == name || fn.Recv != nil && "method:"+fn.Name.Name == name) {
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

func bodyOfAssignedFunction(block *ast.BlockStmt, name string) *ast.BlockStmt {
	for _, stmt := range block.List {
		if assign, ok := stmt.(*ast.AssignStmt); ok && len(assign.Lhs) == 1 && len(assign.Rhs) == 1 {
			ident, named := assign.Lhs[0].(*ast.Ident)
			fn, literal := assign.Rhs[0].(*ast.FuncLit)
			if named && literal && ident.Name == name {
				return fn.Body
			}
		}
	}
	log.Fatalf("local function %s no longer exists", name)
	return nil
}

func sourceCapture(block *ast.BlockStmt, phase string) {
	var handlers []*ast.FuncLit
	ast.Inspect(block, func(node ast.Node) bool {
		assign, ok := node.(*ast.AssignStmt)
		if !ok || len(assign.Lhs) != 1 || len(assign.Rhs) != 1 {
			return true
		}
		ident, ok := assign.Lhs[0].(*ast.Ident)
		if !ok || ident.Name != "api" {
			return true
		}
		ast.Inspect(assign.Rhs[0], func(node ast.Node) bool {
			if fn, ok := node.(*ast.FuncLit); ok && fn.Type.Params.NumFields() == 2 {
				handlers = append(handlers, fn)
			}
			return true
		})
		return false
	})
	if len(handlers) != 1 {
		log.Fatalf("%s responder suite changed: API capture handlers=%d", phase, len(handlers))
	}
	handler := handlers[0]
	handler.Body.List = append(statements(fmt.Sprintf(`
		if err := writeEvidenceReport(t, %q, r); err != nil {
			t.Error(err)
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}`, phase)), handler.Body.List...)
}

func freezeAssignment(block *ast.BlockStmt, name, expression string) {
	matches := 0
	for _, stmt := range block.List {
		switch node := stmt.(type) {
		case *ast.IfStmt:
			stmt = node.Init
		}
		assign, ok := stmt.(*ast.AssignStmt)
		if !ok || len(assign.Lhs) != 1 {
			continue
		}
		if ident, ok := assign.Lhs[0].(*ast.Ident); ok && ident.Name == name {
			matches++
			clock, err := parser.ParseExpr(expression)
			must(err)
			assign.Rhs = []ast.Expr{clock}
		}
	}
	if matches != 1 {
		log.Fatalf("expected one clock assignment to %s, found %d", name, matches)
	}
}

func freezeObservationClock(block *ast.BlockStmt) {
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
		log.Fatalf("observation clock fields: %d", matches)
	}
}

func writeGo(fset *token.FileSet, file *ast.File, path string) {
	var output bytes.Buffer
	must(format.Node(&output, fset, file))
	must(os.WriteFile(path, output.Bytes(), 0600))
}

func addClockOverlay(source, function, out string, replace map[string]string) {
	fset, file := parse(source)
	freezeObservationClock(body(file, function))
	clockOut := filepath.Join(out, filepath.Base(source))
	writeGo(fset, file, clockOut)
	replace[source] = clockOut
}

func main() {
	if len(os.Args) != 7 {
		log.Fatal("usage: overlay PHASE SCANNER CATALOG FIXTURE OUTPUT SCRIBE_ROOT")
	}
	phase, scanner, catalog, fixture, out, sdk := os.Args[1], os.Args[2], os.Args[3], os.Args[4], os.Args[5], os.Args[6]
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
		block := body(file, "TestMySQLGreetingSourceAndAdmission")
		freezeAssignment(block, "today", "evidenceClock[:10]")
		sourceCapture(block, phase)
		addClockOverlay(filepath.Join(scanner, "internal/scribe/mysql_greeting.go"), "readMySQLGreeting", out, replace)
	case "redis":
		dest = filepath.Join(scanDir, "redis_hello_test.go")
		fset, file = parse(dest)
		block := body(file, "TestRedisHelloSourceSubmission")
		freezeAssignment(block, "now", "evidenceClock")
		sourceCapture(block, phase)
		addClockOverlay(filepath.Join(scanner, "internal/scribe/redis_hello.go"), "readRedisHello", out, replace)
	case "sql":
		dest = filepath.Join(scanDir, "tds_prelogin_build_test.go")
		fset, file = parse(dest)
		block := body(file, "TestTDSPreloginBuildCommunityLoopbackAndSourcePayload")
		freezeAssignment(block, "today", "evidenceClock[:10]")
		sourceCapture(block, phase)
		addClockOverlay(filepath.Join(sdk, "capability/tdscap/tds.go"), "method:Function", out, replace)
	case "nginx":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/http-server-release/scanner_admission_test.go"))
		block := body(file, "TestHttpServerReleaseScannerAdmissionAndMapping")
		sourceCapture(bodyOfAssignedFunction(block, "runPhaseWithClock"), phase)
		block.List = append(block.List, statements(`
			t.Run("stale open-ended NGINX support", func(t *testing.T) {
				requests, records, summaries, _ := runPhaseWithClock(t, []string{"nginx/1.30.0"}, sirius.Port{ServiceName: "http"}, func() time.Time {
					return time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
				})
				if requests != 1 || len(records) != 0 || len(summaries) != 0 {
					t.Fatalf("stale NGINX declaration: requests=%d records=%+v summaries=%+v", requests, records, summaries)
				}
			})`)...)

	case "tls":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/tls-negotiation/tls_negotiation_profile_test.go"))
		block := body(file, "TestTLSNegotiationCommunityProfileAdmissionEndToEnd")
		afterAssignment(block, "recs10", `if err == nil { captureEvidence(t, "tls10", ip10, recs10, port10) }`)
		afterAssignment(block, "recs11", `if err == nil { captureEvidence(t, "tls11", ip11, recs11, port11) }`)
	case "smb":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/smb-negotiate/smb_profile_policy_test.go"))
		sourceCapture(body(file, "runSerializedScribePhase"), phase)
	case "tds-policy":
		fset, file = parse(filepath.Join(catalog, "scribe/tests/database-transport/tds_profile_test.go"))
		sourceCapture(body(file, "TestDatabaseTransportTDSSavedProfile"), phase)
	case "esxi":
		dest = filepath.Join(scanDir, "virtualization_public_build_test.go")
		fset, file = parse(dest)
		block := body(file, "TestVirtualizationPublicBuildEndToEndAndCommunityPayload")
		afterAssignment(block, "vulns", `captureEvidence(t, "esxi", ip7, vulns, int(port7))`)
		source := filepath.Join(sdk, "capability/vmwarecap/vmware.go")
		clockSet, clockFile := parse(source)
		freezeAssignment(body(clockFile, "method:Function"), "observedAt", fixedClock)
		clockOut := filepath.Join(out, "vmware.go")
		writeGo(clockSet, clockFile, clockOut)
		replace[source] = clockOut
	default:
		log.Fatalf("unknown scanner phase %s", phase)
	}
	output := filepath.Join(out, "responder_test.go")
	writeGo(fset, file, output)
	replace[dest] = output
	must(json.NewEncoder(os.Stdout).Encode(struct{ Replace map[string]string }{replace}))
	fmt.Fprintln(os.Stderr, "Prepared scanner overlay for", phase)
}
