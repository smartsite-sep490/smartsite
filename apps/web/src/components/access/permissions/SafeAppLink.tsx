import { Link, useInRouterContext } from 'react-router-dom';

export function SafeAppLink({
  to,
  label,
  className = 'inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F66B17]',
}: {
  to: string;
  label: string;
  className?: string;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={to} className={className}>
        {label}
      </Link>
    );
  }
  return (
    <a href={to} className={className}>
      {label}
    </a>
  );
}
