package handlers

import (
	"encoding/json"
	"testing"
)

func TestHostReportFindingMetadataNumbers(t *testing.T) {
	const body = `{"host":{"vulnerabilities":[{"riskScore":2,"metadata":{"port":443,
		"finding_metadata":{"sequence":9007199254740993,"ratio":1.125,"checks":[true,2]}}}]}}`
	var basic AddHostWithSourceRequest
	var enhanced EnhancedHostRequest
	for _, report := range []any{&basic, &enhanced} {
		if err := json.Unmarshal([]byte(body), report); err != nil {
			t.Fatal(err)
		}
	}
	for _, host := range []map[string]any{basic.Host.Vulnerabilities[0].Metadata, enhanced.Host.Vulnerabilities[0].Metadata} {
		finding := host["finding_metadata"].(map[string]any)
		checks := finding["checks"].([]any)
		if finding["sequence"] != json.Number("9007199254740993") || finding["ratio"] != json.Number("1.125") ||
			host["port"] != json.Number("443") || checks[0] != true || checks[1] != json.Number("2") {
			t.Fatalf("unexpected metadata %#v", host)
		}
	}
}
