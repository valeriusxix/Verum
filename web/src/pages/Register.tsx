/**
 * `/register` and `/claim/:slug`. The full flow (QIE Wallet, live contract checks, milestones,
 * one `registerFull` signature, backfill progress) is Day 7. Until then this page says so plainly.
 */
import { Link, useParams } from 'react-router-dom';
import { useDocumentTitle } from '../lib/hooks';
import s from './Project.module.css';

export default function Register() {
  const { slug } = useParams();
  useDocumentTitle(slug ? `Claim ${slug} · Verum` : 'Register · Verum');
  return (
    <div className="page">
      <div className={s.notFound}>
        <h1 className={`${s.h1} display`}>{slug ? `Claim ${slug}` : 'Register your project'}</h1>
        <p className="muted" style={{ maxWidth: '60ch' }}>
          One QIE Wallet signature registers your contracts, team wallets and three milestones in the Verum registry. Registration
          opens with the registry flow on 22 Nov.
        </p>
        <Link to={slug ? `/p/${slug}` : '/explore'} className="btn">
          {slug ? 'Back to the dashboard' : 'Explore the leaderboard'}
        </Link>
      </div>
    </div>
  );
}
