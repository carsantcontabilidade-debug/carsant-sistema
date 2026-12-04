// Leitura de certificados A1 (.pfx/.p12) NO NAVEGADOR: a senha nunca sai do computador.
// Aceita o formato antigo (RC2/3DES) e o moderno (AES). Devolve os PEMs para o cofre do sistema.
import forge from 'node-forge'

const soDigitos = (s) => String(s || '').replace(/\D/g, '')

// Candidatas de senha a partir do nome do arquivo: o nome inteiro e os trechos separados
// por espaço, "_", "-", "." ou parênteses; também o que vier depois de "senha"/"pw"/"pass".
export function senhasDoNome(nomeArquivo) {
  const base = String(nomeArquivo || '').replace(/\.(pfx|p12)$/i, '').trim()
  const set = new Set()
  if (base) set.add(base)
  const m = base.match(/(?:senha|pw|pass|password)\s*[:=\-_ ]\s*(\S+)/i)
  if (m) set.add(m[1].replace(/[()[\]]/g, ''))
  for (const t of base.split(/[\s_\-.()[\]]+/)) if (t.length >= 4) set.add(t)
  return [...set]
}

function cnpjDoCertificado(cert) {
  const cn = cert.subject.getField('CN')?.value || ''
  const m = cn.match(/:(\d{14})\b/)
  if (m) return m[1]
  // e-CNPJ: OID 2.16.76.1.3.3 dentro do subjectAltName (otherName)
  const san = cert.getExtension('subjectAltName')
  if (san?.value) {
    const bytes = typeof san.value === 'string' ? san.value : ''
    const i = bytes.indexOf(forge.asn1.oidToDer('2.16.76.1.3.3').getBytes())
    if (i >= 0) {
      const trecho = soDigitos(bytes.slice(i, i + 40))
      const c = trecho.match(/\d{14}/)
      if (c) return c[0]
    }
  }
  const tudo = cert.subject.attributes.map((a) => a.value).join(' ')
  return (tudo.match(/\d{14}/) || [])[0] || null
}

// Tenta abrir o .pfx com cada senha candidata. Lança erro "SENHA" se nenhuma servir.
export function abrirPfx(arrayBuffer, senhas) {
  const der = forge.util.binary.raw.encode(new Uint8Array(arrayBuffer))
  let asn1
  try { asn1 = forge.asn1.fromDer(der) } catch { throw new Error('ARQUIVO') }
  let p12 = null
  let senhaUsada = null
  for (const s of senhas) {
    try { p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, s); senhaUsada = s; break } catch { /* tenta a próxima */ }
  }
  if (!p12) throw new Error('SENHA')

  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ]
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []
  const chave = keyBags.find((b) => b.key)?.key
  if (!chave) throw new Error('SEM_CHAVE')
  const certs = certBags.map((b) => b.cert).filter(Boolean)
  // certificado do titular = o que corresponde à chave privada
  const titular = certs.find((c) => c.publicKey?.n && chave.n && c.publicKey.n.equals(chave.n)) || certs[0]
  if (!titular) throw new Error('SEM_CERTIFICADO')
  const demais = certs.filter((c) => c !== titular)

  const cnpj = cnpjDoCertificado(titular)
  const cn = titular.subject.getField('CN')?.value || ''
  return {
    senhaUsada,
    cnpj,
    titular: cn.replace(/:\d{11,14}$/, '').trim(),
    emissor: titular.issuer.getField('CN')?.value || '',
    validade_inicio: titular.validity.notBefore.toISOString(),
    validade_fim: titular.validity.notAfter.toISOString(),
    certPem: [titular, ...demais].map((c) => forge.pki.certificateToPem(c)).join(''),
    keyPem: forge.pki.privateKeyToPem(chave),
  }
}
