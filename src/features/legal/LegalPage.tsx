import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { Brand } from '@/features/shared/Brand';

export function LegalPage({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <main className="athena-page">
    <header className="athena-top container"><Link to="/" className="athena-back"><ArrowLeft size={16} />Voltar ao site</Link><Brand /></header>
    <section className="container cd-shell legal-shell" aria-labelledby="legal-title">
      <div><div className="eyebrow"><span className="dot" />DOCUMENTOS ADVEXON</div><h1 id="legal-title" className="section-title">{title}</h1><p className="section-copy">{description}</p><p className="cd-small">Última atualização: 20 de dezembro de 2026.</p></div>
      <article className="cd-card legal-document">{children}</article>
      <nav className="legal-navigation" aria-label="Documentos legais"><Link className="nav-link" to="/termos-de-uso">Termos de Uso</Link><Link className="nav-link" to="/politica-de-privacidade">Política de Privacidade</Link><Link className="nav-link" to="/politica-de-cancelamento">Política de Cancelamento</Link></nav>
    </section>
  </main>;
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return <section><h2>{title}</h2>{children}</section>;
}
