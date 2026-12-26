# Shared Community revisions for source evidence integration fixtures.
goapi_endpoint=09118233f31f7df143c55adc241deb149ee81497      # go-api#41 (migration 013)
sirius_profiles=0191a5e41238f318d90c0a35999db7729f727d63     # Sirius#231
sirius_evidence=b7fa37f0c2420c17df37fdf1391ef2e82bb0a76b     # Sirius#232
sirius_endpoints=ce2c382ea0c97e597f68321d307e32c6a287b030    # Sirius#233

write_community_api_workspace() {
cat > "$work/api.work" <<EOF
go 1.24.1

use (
	$work/sirius/sirius-api
	$work/go-api
)
EOF
}
