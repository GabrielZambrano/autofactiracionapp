import fs from 'node:fs';
import path from 'node:path';
const files = ['index.js', 'index.mjs'].map((name) => path.resolve('node_modules/osodreamer-sri-xml-signer/dist', name));
const providerNeedle = 'const issuerName = mainCertificate.cert.issuer.attributes.slice().reverse().map((attr) => `${attr.shortName || attr.type}=${attr.value}`).join(",");';
const providerReplacement = `const issuerName = mainCertificate.cert.issuer.attributes.slice().reverse().map((attr) => {
      if (attr.type === "2.5.4.97") {
        const utf8 = forge3.util.encodeUtf8(attr.value);
        const derUtf8 = \`#0c\${utf8.length.toString(16).padStart(2, "0")}\${forge3.util.bytesToHex(utf8)}\`;
        return \`\${attr.type}=\${derUtf8}\`;
      }
      return \`\${attr.shortName || attr.type}=\${attr.value}\`;
    }).join(",");`;
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  let source = fs.readFileSync(file, 'utf8');
  if (!source.includes(providerReplacement)) {
    if (!source.includes(providerNeedle)) throw new Error(`No se encontró el punto de compatibilidad UANATACA en ${file}`);
    source = source.replace(providerNeedle, providerReplacement);
  }
  const soapNeedle = `async function createSoapClient(wsdlUrl) {
  return await soap.createClientAsync(wsdlUrl);
}`;
  const soapReplacement = `async function createSoapClient(wsdlUrl) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await soap.createClientAsync(wsdlUrl, {
        wsdl_headers: {
          "User-Agent": "Mozilla/5.0 (compatible; AutoFacturacion-SRI/1.0)",
          Accept: "text/xml,application/xml;q=0.9,*/*;q=0.8"
        },
        wsdl_options: { timeout: 20000, maxRedirects: 0 }
      });
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 750));
    }
  }
  throw lastError;
}`;
  if (!source.includes(soapReplacement)) {
    if (!source.includes(soapNeedle)) throw new Error(`No se encontró el cliente SOAP en ${file}`);
    source = source.replace(soapNeedle, soapReplacement);
  }
  fs.writeFileSync(file, source);
}
