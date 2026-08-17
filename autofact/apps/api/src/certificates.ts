import crypto from 'node:crypto';
import forge from 'node-forge';

const attribute = (attributes: forge.pki.CertificateField[], name: string) => attributes.find((item) => item.shortName === name || item.name === name)?.value ?? '';

export type CertificateDetails = {
  subject: string;
  issuer: string;
  validFrom: Date;
  expiresAt: Date;
  serialNumber: string;
  fingerprint: string;
  identities: string[];
};

export function inspectPkcs12(buffer: Buffer, password: string): CertificateDetails {
  try {
    const binary = forge.util.createBuffer(buffer.toString('binary'));
    const asn1 = forge.asn1.fromDer(binary);
    const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
    const bags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const cert = bags.map((bag) => bag.cert).filter((item): item is forge.pki.Certificate => Boolean(item)).sort((a, b) => b.validity.notAfter.getTime() - a.validity.notAfter.getTime())[0];
    if (!cert) throw new Error('El archivo no contiene un certificado');
    const privateBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? [];
    if (!privateBags.some((bag) => bag.key)) throw new Error('El archivo no contiene una clave privada');
    const values = cert.subject.attributes.map((item) => String(item.value));
    const identities = [...new Set(values.flatMap((value) => value.match(/\d{10}|\d{13}/g) ?? []))];
    return {
      subject: String(attribute(cert.subject.attributes, 'CN')) || cert.subject.attributes.map((item) => `${item.shortName || item.type}=${item.value}`).join(', '),
      issuer: String(attribute(cert.issuer.attributes, 'CN')) || cert.issuer.attributes.map((item) => `${item.shortName || item.type}=${item.value}`).join(', '),
      validFrom: cert.validity.notBefore,
      expiresAt: cert.validity.notAfter,
      serialNumber: cert.serialNumber,
      fingerprint: crypto.createHash('sha256').update(buffer).digest('hex'),
      identities,
    };
  } catch (error) {
    throw new Error(`No se pudo abrir la firma. Verifique el archivo y la contraseña: ${error instanceof Error ? error.message : 'archivo inválido'}`);
  }
}

export function assertCertificateUsable(details: CertificateDetails, driverRuc: string) {
  const now = new Date();
  if (details.validFrom > now) throw new Error('La firma todavía no está vigente');
  if (details.expiresAt <= now) throw new Error('La firma electrónica está caducada');
  const expected = [driverRuc, driverRuc.slice(0, 10)];
  if (!details.identities.some((id) => expected.includes(id))) throw new Error('La firma no pertenece al RUC o cédula del conductor');
}
