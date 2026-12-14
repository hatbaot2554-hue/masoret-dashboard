'use client';

import { useEffect, useState } from 'react';

export type AdminNavItem = { key: string; label: string };

type AdminNavGroup = {
  id: string;
  label: string;
  icon: string;
  items: AdminNavItem[];
};

const NAV_GROUPS: AdminNavGroup[] = [
  {
    id: 'overview',
    label: 'סקירה',
    icon: '◧',
    items: [{ key: 'dashboard', label: 'לוח בקרה' }],
  },
  {
    id: 'sales',
    label: 'מכירות',
    icon: '▤',
    items: [
      { key: 'orders', label: 'הזמנות' },
      { key: 'customers', label: 'לקוחות' },
      { key: 'coupons', label: 'קופונים' },
    ],
  },
  {
    id: 'catalog',
    label: 'קטלוג',
    icon: '◈',
    items: [{ key: 'products', label: 'מוצרים' }],
  },
  {
    id: 'data',
    label: 'נתונים',
    icon: '▦',
    items: [
      { key: 'reports', label: 'דוחות' },
      { key: 'graphs', label: 'גרפים' },
    ],
  },
  {
    id: 'system',
    label: 'מערכת',
    icon: '⚙',
    items: [
      { key: 'health', label: 'בריאות האתר' },
      { key: 'management', label: 'ניהול' },
      { key: 'settings', label: 'הגדרות' },
    ],
  },
];

const STORAGE_KEY = 'admin_nav_open_groups';

function groupOfView(view: string): string | undefined {
  return NAV_GROUPS.find((group) => group.items.some((item) => item.key === view))?.id;
}

type Props = {
  active: string;
  allowedKeys: string[];
  onNavigate: (key: string) => void;
  onLogout: () => void;
  userName: string;
};

export default function AdminSidebar({ active, allowedKeys, onNavigate, onLogout, userName }: Props) {
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Remember which groups the user opened. Only the active group opens on a fresh visit.
  useEffect(() => {
    const activeGroup = groupOfView(active);
    let stored: string[] | null = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      stored = Array.isArray(parsed) ? parsed.filter((value) => typeof value === 'string') : null;
    } catch {
      stored = null;
    }
    const base = stored || (activeGroup ? [activeGroup] : ['sales']);
    const next = activeGroup && !base.includes(activeGroup) ? [...base, activeGroup] : base;
    setOpenGroups(next);
    // Run once on mount; later changes are stored by toggleGroup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [drawerOpen]);

  function toggleGroup(id: string) {
    setOpenGroups((current) => {
      const next = current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage can be blocked. The menu still works without memory.
      }
      return next;
    });
  }

  function go(key: string) {
    onNavigate(key);
    setDrawerOpen(false);
  }

  const groups = NAV_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => allowedKeys.includes(item.key)) }))
    .filter((group) => group.items.length > 0);

  return (
    <>
      <button
        className="admin-menu-toggle"
        type="button"
        aria-label="פתיחת תפריט הניווט"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
      >
        ☰ תפריט
      </button>

      {drawerOpen && <div className="admin-nav-backdrop" onClick={() => setDrawerOpen(false)} />}

      <aside className={drawerOpen ? 'wp-sidebar open' : 'wp-sidebar'}>
        <div className="wp-logo">
          מסורת
          <span>ניהול החנות</span>
        </div>

        <button className="admin-nav-close" type="button" onClick={() => setDrawerOpen(false)}>
          סגור תפריט
        </button>

        <nav className="admin-nav" aria-label="ניווט לוח הבקרה">
          {groups.map((group) => {
            const isOpen = openGroups.includes(group.id);
            const hasActive = group.items.some((item) => item.key === active);
            return (
              <section key={group.id} className={hasActive ? 'admin-nav-group has-active' : 'admin-nav-group'}>
                <button
                  className="admin-nav-group-head"
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggleGroup(group.id)}
                >
                  <span>
                    <i aria-hidden="true">{group.icon}</i>
                    {group.label}
                  </span>
                  <b aria-hidden="true">{isOpen ? '−' : '+'}</b>
                </button>

                {isOpen && (
                  <div className="admin-nav-items">
                    {group.items.map((item) => (
                      <button
                        key={item.key}
                        className={item.key === active ? 'active' : ''}
                        type="button"
                        aria-current={item.key === active ? 'page' : undefined}
                        onClick={() => go(item.key)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </nav>

        <div className="admin-nav-foot">
          <span>{userName}</span>
          <button type="button" onClick={onLogout}>
            התנתק
          </button>
        </div>
      </aside>
    </>
  );
}
