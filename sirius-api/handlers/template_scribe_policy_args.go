package handlers

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

var scribePolicyArgName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// Validate the stored profile envelope here. The scanner also checks the
// resolved module selection and validates values against the installed catalog.
func validateTemplateScribePolicyArgs(template *Template) error {
	if len(template.ScribePolicyArgs) > 32 {
		return fmt.Errorf("scribe_policy_args supports at most 32 modules")
	}
	defaults := slices.Contains(template.EnabledScripts, allScriptsMarker) ||
		slices.Contains(template.EnabledScripts, defaultModulesMarker)
	for id, args := range template.ScribePolicyArgs {
		if !scribeModuleIDPattern.MatchString(id) {
			return fmt.Errorf("scribe_policy_args requires bare Scribe module IDs")
		}
		if !defaults && !slices.Contains(template.EnabledScripts, scribeScriptPrefix+id) {
			return fmt.Errorf("scribe_policy_args requires an explicit module or defaults selection")
		}
		if len(args) == 0 || len(args) > 16 {
			return fmt.Errorf("scribe_policy_args for module %q requires 1 to 16 arguments", id)
		}
		for key, value := range args {
			if !scribePolicyArgName.MatchString(key) || !validProfilePolicyScalar(value) {
				return fmt.Errorf("scribe_policy_args for module %q requires named, bounded scalar settings", id)
			}
		}
	}
	return nil
}

func validProfilePolicyScalar(raw json.RawMessage) bool {
	if len(raw) > 8192 {
		return false
	}
	switch strings.TrimSpace(string(raw)) {
	case "true", "false":
		return true
	}
	var text *string
	if json.Unmarshal(raw, &text) == nil && text != nil {
		return len(*text) > 0 && len(*text) <= 1024 && strings.IndexFunc(*text, unicode.IsControl) < 0
	}
	var integer *int32
	return json.Unmarshal(raw, &integer) == nil && integer != nil
}
