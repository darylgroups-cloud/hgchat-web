import { useEffect, useState, type ReactNode } from 'react';

interface KeepAlivePaneProps {
  active: boolean;
  children: ReactNode;
}

export function KeepAlivePane({ active, children }: KeepAlivePaneProps) {
  const [hasMounted, setHasMounted] = useState(active);

  useEffect(() => {
    if (active && !hasMounted) {
      setHasMounted(true);
    }
  }, [active, hasMounted]);

  if (!hasMounted) return null;

  return (
    <div className={active ? 'contents' : 'hidden'} aria-hidden={!active}>
      {children}
    </div>
  );
}
