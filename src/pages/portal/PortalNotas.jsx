import { useEffect, useState } from 'react'
import EmissorNfse, { chamarEmissor } from '../../components/EmissorNfse'
import { FileText, Loader2 } from 'lucide-react'

// Portal do Cliente: emissão de notas da própria empresa (liberada pela CARSANT).
export default function PortalNotas() {
  const [status, setStatus] = useState(null)

  useEffect(() => {
    chamarEmissor({ tipo: 'emissor-status' }).then(setStatus).catch(() => setStatus({ liberado: false }))
  }, [])

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><FileText className="w-6 h-6" /> Emitir notas</h1>
        <p className="text-sm text-gray-500 mt-1">Emita suas notas fiscais aqui. Elas ficam disponíveis para a CARSANT automaticamente.</p>
      </div>
      {!status ? (
        <div className="card p-6 text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>
      ) : !status.liberado ? (
        <div className="card p-6 text-sm text-gray-600">O emissor de notas ainda não foi liberado para a sua empresa. Fale com a CARSANT para ativar.</div>
      ) : status.modelos.includes('nfse') ? (
        <EmissorNfse modoPortal />
      ) : (
        <div className="card p-6 text-sm text-gray-600">A emissão de NF-e e NFC-e pelo Portal está em preparação. Por enquanto, fale com a CARSANT.</div>
      )}
    </div>
  )
}
