package config

import (
	"bufio"
	"os"
	"sort"
	"strings"
)

type LineKind string

const (
	KindBlank   LineKind = "blank"
	KindComment LineKind = "comment"
	KindKV      LineKind = "kv"
)

type Line struct {
	Kind  LineKind
	Raw   string
	Key   string
	Value string
}

// EnvFile holds the parsed file. Values are what Compose would pass on; Raw is
// the text after the '=' exactly as written.
type EnvFile struct {
	Lines  []Line
	Values map[string]string
	Raw    map[string]string
}

func ParseEnvFile(path string) (*EnvFile, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	out := &EnvFile{
		Lines:  make([]Line, 0, 64),
		Values: make(map[string]string),
		Raw:    make(map[string]string),
	}

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		raw := scanner.Text()
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			out.Lines = append(out.Lines, Line{Kind: KindBlank, Raw: raw})
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			out.Lines = append(out.Lines, Line{Kind: KindComment, Raw: raw})
			continue
		}

		k, v, ok := splitEnvKV(raw)
		if !ok {
			// Preserve unknown rows as comments so rendering remains stable.
			out.Lines = append(out.Lines, Line{Kind: KindComment, Raw: raw})
			continue
		}
		out.Values[k] = decodeEnvValue(v)
		out.Raw[k] = v
		out.Lines = append(out.Lines, Line{Kind: KindKV, Raw: raw, Key: k, Value: out.Values[k]})
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}

	return out, nil
}

func NewEmptyEnvFile() *EnvFile {
	return &EnvFile{
		Lines:  []Line{},
		Values: map[string]string{},
		Raw:    map[string]string{},
	}
}

func Render(base *EnvFile, values map[string]string) string {
	return RenderExisting(base, nil, values)
}

// RenderExisting renders values in the layout of base. A value that is the same
// as in the existing file keeps the exact text it had there. Files written by
// hand or by earlier installers can contain quotes or variable references, and
// rewriting those would change what Compose reads from them.
func RenderExisting(base, existing *EnvFile, values map[string]string) string {
	if base == nil {
		base = NewEmptyEnvFile()
	}

	encode := func(key, value string) string {
		if existing != nil {
			if raw, ok := existing.Raw[key]; ok && existing.Values[key] == value {
				return raw
			}
		}
		return encodeEnvValue(value)
	}

	seen := make(map[string]struct{}, len(values))
	var b strings.Builder

	for _, line := range base.Lines {
		switch line.Kind {
		case KindBlank, KindComment:
			b.WriteString(line.Raw)
		case KindKV:
			v, ok := values[line.Key]
			if !ok {
				v = line.Value
			}
			b.WriteString(line.Key + "=" + encode(line.Key, v))
			seen[line.Key] = struct{}{}
		}
		b.WriteString("\n")
	}

	extra := make([]string, 0, len(values))
	for k := range values {
		if _, ok := seen[k]; !ok {
			extra = append(extra, k)
		}
	}
	sort.Strings(extra)
	if len(extra) > 0 {
		b.WriteString("\n# Added by Sirius installer\n")
		for _, k := range extra {
			b.WriteString(k + "=" + encode(k, values[k]) + "\n")
		}
	}

	return b.String()
}

// splitEnvKV returns the key and the raw text of the value.
func splitEnvKV(raw string) (string, string, bool) {
	idx := strings.IndexRune(raw, '=')
	if idx <= 0 {
		return "", "", false
	}
	key := strings.TrimSpace(raw[:idx])
	if rest, ok := strings.CutPrefix(key, "export "); ok {
		key = strings.TrimSpace(rest)
	}
	if key == "" {
		return "", "", false
	}
	return key, strings.TrimSpace(raw[idx+1:]), true
}

// encodeEnvValue writes a literal value so that Docker Compose reads it back
// unchanged: '$' becomes '$$', and values that Compose would otherwise cut off
// or unquote are quoted.
func encodeEnvValue(v string) string {
	needsQuotes := strings.HasPrefix(v, "'") || strings.HasPrefix(v, `"`) ||
		strings.HasPrefix(v, "#") || strings.Contains(v, " #") || v != strings.TrimSpace(v)
	if !needsQuotes {
		return strings.ReplaceAll(v, "$", "$$")
	}
	if !strings.Contains(v, "'") {
		return "'" + v + "'"
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "$", "$$").Replace(v) + `"`
}

// decodeEnvValue is the reverse of encodeEnvValue and also understands the
// quoting and trailing comments of hand-written files. Variable references such
// as ${NAME} are left as they are.
func decodeEnvValue(raw string) string {
	if raw == "" {
		return ""
	}
	switch raw[0] {
	case '\'':
		if end := strings.IndexByte(raw[1:], '\''); end >= 0 {
			return raw[1 : 1+end]
		}
	case '"':
		var b strings.Builder
		for i := 1; i < len(raw); i++ {
			switch {
			case raw[i] == '"':
				return b.String()
			case raw[i] == '\\' && i+1 < len(raw) && strings.IndexByte(`\"$`, raw[i+1]) >= 0,
				raw[i] == '$' && i+1 < len(raw) && raw[i+1] == '$':
				i++
			}
			b.WriteByte(raw[i])
		}
	}
	if i := strings.Index(raw, " #"); i >= 0 {
		raw = strings.TrimSpace(raw[:i])
	}
	return strings.ReplaceAll(raw, "$$", "$")
}
