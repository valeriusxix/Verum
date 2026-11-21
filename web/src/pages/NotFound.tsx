import { Link } from 'react-router-dom';
import { Omnibox } from '../components/Omnibox';
import { useDocumentTitle } from '../lib/hooks';
import s from './Project.module.css';

export default function NotFound() {
  useDocumentTitle('Not found · Verum');
  return (
    <div className="page">
      <div className={s.notFound}>
        <h1 className={`${s.h1} display`}>Nothing on the record here.</h1>
        <p className="muted">Paste a contract address or type a project name.</p>
        <Omnibox size="md" />
        <Link to="/" className="btn">
          Home
        </Link>
      </div>
    </div>
  );
}
