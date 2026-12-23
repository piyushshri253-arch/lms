'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { useApp } from '@/context/AppContext';
import { DEFAULT_MODULE_VISIBILITY } from '@/lib/dashboard-modules';

export const SuperAdminSidebar: React.FC = () => {
  const pathname = usePathname();
  const { currentUser, logout } = useApp();
  const [moduleVisibility, setModuleVisibility] = useState<Record<string, boolean>>({
    ...DEFAULT_MODULE_VISIBILITY
  });

  useEffect(() => {
    let active = true;
    fetch('/api/super-admin/module-permissions')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.modules) setModuleVisibility(data.modules);
      })
      .catch(() => {});

    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<Record<string, boolean>>).detail;
      if (detail && typeof detail === 'object') setModuleVisibility(detail);
    };
    window.addEventListener('morena_dashboard_modules_updated', onUpdated);
    return () => {
      active = false;
      window.removeEventListener('morena_dashboard_modules_updated', onUpdated);
    };
  }, []);

  const isVisible = (key?: string) => !key || moduleVisibility[key] !== false;

  const isFinanceRoute = pathname.startsWith('/super-admin/finance');
  const isSupportRoute = pathname.includes('/support');
  const [financeExpanded, setFinanceExpanded] = useState(true);
  const [supportExpanded, setSupportExpanded] = useState(true);

  // Keep expanded if user is in finance or support section
  useEffect(() => {
    if (isFinanceRoute) {
      setFinanceExpanded(true);
    }
    if (isSupportRoute) {
      setSupportExpanded(true);
    }
  }, [isFinanceRoute, isSupportRoute]);

  const supportSubmodules = [
    { label: 'All Inquiries', href: '/super-admin/support', icon: 'all_inclusive' },
    { label: 'Payment & Payouts', href: '/super-admin/support?category=PAYMENT_ISSUE', icon: 'payments' },
    { label: 'Course Approval QA', href: '/super-admin/support?category=COURSE_APPROVAL_ISSUE', icon: 'verified' },
    { label: 'Bank & KYC Verification', href: '/super-admin/support?category=BANK_VERIFICATION_ISSUE', icon: 'account_balance' },
    { label: 'Technical & Bug Desk', href: '/super-admin/support?category=TECHNICAL_ISSUE', icon: 'build' },
    { label: 'Faculty Inquiries', href: '/super-admin/support?role=INSTRUCTOR', icon: 'groups' },
    { label: 'Student Helpdesk', href: '/super-admin/support?role=STUDENT', icon: 'school' }
  ];

  const financeSubmodules = [
    { label: 'Financial Overview', href: '/super-admin/finance', icon: 'analytics' },
    { label: 'All Instructors', href: '/super-admin/finance/instructors', icon: 'badge' },
    { label: 'All Courses', href: '/super-admin/finance/courses', icon: 'auto_stories' },
    { label: 'Courses Sold', href: '/super-admin/finance/sales', icon: 'shopping_bag' },
    { label: 'Courses Refunded', href: '/super-admin/finance/refunds', icon: 'replay' },
    { label: 'Instructor Payments', href: '/super-admin/finance/payouts', icon: 'payments' },
    { label: 'Instructor Bank Details', href: '/super-admin/finance/bank-details', icon: 'account_balance' },
    { label: 'TDS Management', href: '/super-admin/finance/tds', icon: 'receipt' },
    { label: 'GST Management', href: '/super-admin/finance/gst', icon: 'percent' },
    { label: 'Payment Gateway Fees', href: '/super-admin/finance/gateway-fees', icon: 'credit_card' },
    { label: 'Transaction History', href: '/super-admin/finance/transactions', icon: 'receipt_long' },
    { label: 'Failed Transactions', href: '/super-admin/finance/failed-transactions', icon: 'error_outline' },
    { label: 'Financial Reports', href: '/super-admin/finance/reports', icon: 'description' },
    { label: 'Communication Center', href: '/super-admin/finance/communications', icon: 'forward_to_inbox' }
  ];

  const navGroups = [
    {
      group: 'Core Platform',
      items: [
        { label: 'Platform Overview', href: '/super-admin', icon: 'dashboard' },
        { label: 'Dashboard Permissions', href: '/super-admin/permissions', icon: 'tune' },
        { label: 'Team Org Chart & Hierarchy', href: '/super-admin/hierarchy', icon: 'account_tree', moduleKey: 'superadmin.hierarchy' },
        { label: 'Tenant Organizations', href: '/super-admin/admins', icon: 'domain', moduleKey: 'superadmin.admins' },
        { label: 'Student Directory', href: '/super-admin/students', icon: 'school', moduleKey: 'superadmin.students' },
        { label: 'Faculty & Auditors', href: '/super-admin/instructors', icon: 'groups', moduleKey: 'superadmin.instructors' },
        { label: 'Bank & Payout Approvals', href: '/super-admin/users', icon: 'account_balance', moduleKey: 'superadmin.finance' },
        { label: 'Audit Studio (QA)', href: '/reviewer', icon: 'verified', moduleKey: 'portal.reviewer' }
      ]
    },
    {
      group: 'Learning Architecture',
      items: [
        { label: 'Master Courses', href: '/super-admin/courses', icon: 'menu_book' },
        { label: 'Accredited Certificates', href: '/super-admin/certificates', icon: 'workspace_premium' },
        { label: 'Category Taxonomy', href: '/super-admin/categories', icon: 'category' }
      ]
    },
    {
      group: 'Commerce & Subscriptions',
      items: [
        { label: 'Orders & Payments', href: '/super-admin/orders', icon: 'receipt_long' },
        { label: 'Refunds Center', href: '/super-admin/refunds', icon: 'currency_exchange' },
        { label: 'Promo Coupons', href: '/super-admin/coupons', icon: 'confirmation_number' }
      ]
    },
    {
      group: 'Broadcasts & Outreach',
      items: [
        { label: 'Platform Announcements', href: '/super-admin/announcements', icon: 'campaign' },
        { label: 'Broadcast Notifications', href: '/super-admin/notifications', icon: 'notifications' }
      ]
    },
    {
      group: 'System & Security',
      items: [
        { label: 'Master Profile', href: '/super-admin/profile', icon: 'person' },
        { label: 'Email / SMTP Config', href: '/super-admin/settings/email', icon: 'mail' },
        { label: 'System Health', href: '/super-admin/health', icon: 'health_and_safety' },
        { label: 'Audit Trail', href: '/super-admin/audit', icon: 'history' },
        { label: 'Platform Settings', href: '/super-admin/settings', icon: 'settings' }
      ]
    }
  ];

  return (
    <aside className="w-64 bg-surface-container-lowest border-r border-outline-variant flex flex-col h-screen sticky top-0 shrink-0 select-none z-30">
      {/* Brand Header */}
      <div className="p-5 border-b border-outline-variant/60 flex items-center justify-between">
        <Link href="/super-admin" className="flex items-center gap-2.5 group">
          <div className="w-9 h-9 bg-primary text-on-primary rounded-xl flex items-center justify-center font-black shadow-sm group-hover:scale-105 transition-transform">
            A
          </div>
          <div>
            <span className="font-extrabold text-sm text-on-surface tracking-tight block leading-tight">
              MORENA TEACH
            </span>
            <span className="text-[10px] font-mono text-outline font-bold">
              SUPER ADMINISTRATOR
            </span>
          </div>
        </Link>
      </div>

      {/* Nav Hierarchy */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {/* Core Platform */}
        <div className="space-y-1">
          <p className="px-3 text-[10px] font-mono font-extrabold uppercase tracking-wider text-outline">
            {navGroups[0].group}
          </p>
          <div className="space-y-0.5 pt-0.5">
            {navGroups[0].items.filter((item: any) => isVisible(item.moduleKey)).map((item) => {
              const isActive = pathname === item.href;
              return (
                <Link
                  key={`${item.label}-${item.href}`}
                  href={item.href}
                  className={`flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                    isActive
                      ? 'bg-primary text-on-primary shadow-xs font-extrabold'
                      : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
                  }`}
                >
                  <Icon name={item.icon} size={18} fill={isActive} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>

        {/* ACCOUNTS & FINANCE MODULE */}
        {isVisible('superadmin.finance') && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setFinanceExpanded(!financeExpanded)}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              isFinanceRoute
                ? 'bg-primary/10 text-primary font-extrabold'
                : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Icon
                name="account_balance_wallet"
                size={18}
                fill={isFinanceRoute}
                className={isFinanceRoute ? 'text-primary' : 'text-primary/70'}
              />
              <span className="truncate tracking-tight font-bold">Accounts &amp; Finance</span>
            </div>
            <Icon
              name="expand_more"
              size={16}
              className={`text-outline transition-transform duration-200 ${financeExpanded ? 'rotate-180 text-primary' : ''}`}
            />
          </button>

          {financeExpanded && (
            <div className="pl-6 pr-1 space-y-0.5 pt-0.5 pb-1">
              {financeSubmodules.map((sub) => {
                const isSubActive = pathname === sub.href;
                return (
                  <Link
                    key={sub.href}
                    href={sub.href}
                    className={`block py-1.5 px-3 rounded-lg text-[12px] font-semibold transition-all ${
                      isSubActive
                        ? 'bg-primary text-on-primary font-bold shadow-2xs'
                        : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low'
                    }`}
                  >
                    {sub.label}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
        )}

        {/* SUPPORT & HELPDESK MODULE */}
        {isVisible('superadmin.support') && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setSupportExpanded(!supportExpanded)}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              isSupportRoute
                ? 'bg-primary/10 text-primary font-extrabold'
                : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Icon
                name="support_agent"
                size={18}
                fill={isSupportRoute}
                className={isSupportRoute ? 'text-primary' : 'text-primary/70'}
              />
              <span className="truncate tracking-tight font-bold">Support &amp; Helpdesk</span>
            </div>
            <Icon
              name="expand_more"
              size={16}
              className={`text-outline transition-transform duration-200 ${supportExpanded ? 'rotate-180 text-primary' : ''}`}
            />
          </button>

          {supportExpanded && (
            <div className="pl-6 pr-1 space-y-0.5 pt-0.5 pb-1">
              {supportSubmodules.map((sub) => {
                const isSubActive = pathname === sub.href;
                return (
                  <Link
                    key={sub.href}
                    href={sub.href}
                    className={`block py-1.5 px-3 rounded-lg text-[12px] font-semibold transition-all ${
                      isSubActive
                        ? 'bg-primary text-on-primary font-bold shadow-2xs'
                        : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low'
                    }`}
                  >
                    {sub.label}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
        )}

        {/* Other Nav Groups */}
        {navGroups
          .slice(1)
          .filter((g) => {
            if (g.group === 'Learning Architecture') return isVisible('superadmin.courses');
            if (g.group === 'Commerce & Subscriptions') return isVisible('superadmin.commerce');
            if (g.group === 'System & Security') return isVisible('superadmin.system');
            return true;
          })
          .map((g, idx) => (
          <div key={`${g.group}-${idx}`} className="space-y-1">
            <p className="px-3 text-[10px] font-mono font-extrabold uppercase tracking-wider text-outline">
              {g.group}
            </p>
            <div className="space-y-0.5 pt-0.5">
              {g.items.map((item) => {
                const isActive = pathname === item.href;

                return (
                  <Link
                    key={`${g.group}-${item.label}-${item.href}`}
                    href={item.href}
                    className={`flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                      isActive
                        ? 'bg-primary text-on-primary shadow-xs font-extrabold'
                        : 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
                    }`}
                  >
                    <Icon name={item.icon} size={18} fill={isActive} />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* User Footer */}
      <div className="p-3 border-t border-outline-variant/60 bg-surface-container-low/40">
        <Link
          href="/super-admin/profile"
          className="flex items-center justify-between p-2 rounded-xl bg-surface-container-lowest hover:bg-surface-container border border-outline-variant/60 transition-colors block"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <UserAvatar
              avatar={currentUser?.avatar}
              name={currentUser?.name || 'Super Admin'}
              size="sm"
              shape="rounded"
              className="w-8 h-8"
            />
            <div className="min-w-0">
              <p className="font-extrabold text-xs text-on-surface truncate">
                {currentUser?.name || 'Super Admin'}
              </p>
              <p className="text-[10px] font-mono text-primary truncate font-bold">
                SUPER_ADMIN
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              logout();
            }}
            className="p-1.5 text-outline hover:text-error hover:bg-error-container/20 rounded-lg transition-colors cursor-pointer"
            title="Sign Out"
          >
            <Icon name="logout" size={16} />
          </button>
        </Link>
      </div>
    </aside>
  );
};
