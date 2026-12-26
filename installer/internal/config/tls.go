package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"time"
)

const defaultGRPCServerCertDays = 825

const (
	grpcServerCertCN  = "sirius-engine"
	grpcServerCertOrg = "Sirius Scan"
)

// IsGeneratedGRPCServerCert reports whether certPEM was made by
// GenerateSelfSignedGRPCServerCert, as opposed to one supplied by the operator.
func IsGeneratedGRPCServerCert(certPEM []byte) bool {
	block, _ := pem.Decode(certPEM)
	if block == nil {
		return false
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return false
	}
	return cert.Subject.CommonName == grpcServerCertCN &&
		len(cert.Subject.Organization) == 1 && cert.Subject.Organization[0] == grpcServerCertOrg &&
		cert.CheckSignature(cert.SignatureAlgorithm, cert.RawTBSCertificate, cert.Signature) == nil
}

// GenerateSelfSignedGRPCServerCert creates a self-signed X.509 v3 server
// certificate (ECDSA P-256) and PKCS#8 PEM private key suitable for the
// sirius-engine gRPC agent listener out of the box.
func GenerateSelfSignedGRPCServerCert(now time.Time) (certPEM, keyPEM []byte, err error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate ECDSA P-256 key: %w", err)
	}

	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serialNumber, err := rand.Int(rand.Reader, serialLimit)
	if err != nil {
		return nil, nil, fmt.Errorf("generate certificate serial: %w", err)
	}
	if serialNumber.Sign() <= 0 {
		serialNumber = big.NewInt(1)
	}

	tmpl := &x509.Certificate{
		SerialNumber: serialNumber,
		Subject: pkix.Name{
			CommonName:   grpcServerCertCN,
			Organization: []string{grpcServerCertOrg},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(defaultGRPCServerCertDays * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  false,
		DNSNames:              []string{"sirius-engine", "engine", "localhost"},
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
	}

	certDER, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		return nil, nil, fmt.Errorf("create self-signed certificate: %w", err)
	}

	keyDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, nil, fmt.Errorf("marshal PKCS8 private key: %w", err)
	}

	certPEM = pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: certDER,
	})
	keyPEM = pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: keyDER,
	})

	return certPEM, keyPEM, nil
}
