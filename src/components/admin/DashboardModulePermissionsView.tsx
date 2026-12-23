'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { useApp } from '@/context/AppContext';
import {
  DASHBOARD_MODULES,
  DEFAULT_MODULE_VISIBILITY,
  INSTRUCTOR_PORTAL_MODULES,
  DEFAULT_INSTRUCTOR_MODULES,
  STUDENT_PORTAL_MODULES,
  DEFAULT_STUDENT_MODULES,
  DashboardPortalGroup
} from '@/lib/dashboard-modules';

const PORTAL_TABS: Array<'ALL' | DashboardPortalGroup> = [
  'ALL',
  'Admin Dashboard',
  'Super Admin',
  'Instructor Portal',
  'Student Portal',
  'Reviewer & SEO'
];

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  avatar?: string | null;
  status: string;
}

interface DashboardModulePermissionsViewProps {
  backHref?: string;
  adminRolesHref?: string;
  onSaved?: () => void;
}

export const DashboardModulePermissionsView: React.FC<DashboardModulePermissionsViewProps> = ({
  backHref = '/admin',
  adminRolesHref = '/admin/admins',
  onSaved
}) => {
  const { currentUser, showToast } = useApp();
  const [viewMode, setViewMode] = useState<'GLOBAL' | 'PER_USER'>('PER_USER');

  // Global module visibility state
  const [modules, setModules] = useState<Record<string, boolean>>({ ...DEFAULT_MODULE_VISIBILITY });
  const [savedSnapshot, setSavedSnapshot] = useState<Record<string, boolean>>({ ...DEFAULT_MODULE_VISIBILITY });
  const [activeTab, setActiveTab] = useState<'ALL' | DashboardPortalGroup>('ALL');
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  // Per-User (Instructor / Admin / Team) module visibility state
  const [users, setUsers] = useState<UserRow[]>([]);
  const [userOverrides, setUserOverrides] = useState<Record<string, Record<string, boolean>>>({});
  const [roleFilter, setRoleFilter] = useState<string>('INSTRUCTOR');
  const [userSearch, setUserSearch] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [draftUserModules, setDraftUserModules] = useState<Record<string, boolean>>({});
  const [savedUserSnapshot, setSavedUserSnapshot] = useState<Record<string, boolean>>({});
  const [isSavingUser, setIsSavingUser] = useState(false);

  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  useEffect(() => {
    let active = true;
    (async () => {
      setIsLoading(true);
      try {
        const [globalRes, usersRes] = await Promise.all([
          fetch('/api/super-admin/module-permissions'),
          fetch('/api/super-admin/user-module-permissions')
        ]);
        if (globalRes.ok) {
          const data = await globalRes.json();
          if (active && data?.modules) {
            setModules(data.modules);
            setSavedSnapshot(data.modules);
          }
        }
        if (usersRes.ok) {
          const uData = await usersRes.json();
          if (active) {
            const list: UserRow[] = uData?.users || [];
            const overrides: Record<string, Record<string, boolean>> = uData?.userOverrides || {};
            setUsers(list);
            setUserOverrides(overrides);
            const firstInst = list.find((u) => u.role === 'INSTRUCTOR') || list[0];
            if (firstInst) {
              setSelectedUserId(firstInst.id);
            }
          }
        }
      } catch {
      } finally {
        if (active) setIsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || null,
    [users, selectedUserId]
  );

  // Determine which module list applies to the selected user
  const modulesForSelectedUser = useMemo(() => {
    if (!selectedUser) return [];
    if (selectedUser.role === 'INSTRUCTOR') {
      return INSTRUCTOR_PORTAL_MODULES.map((m) => ({ ...m, portal: 'Instructor Portal' as const }));
    }
    if (selectedUser.role === 'ADMIN' || selectedUser.role === 'LMS_ADMIN') {
      return DASHBOARD_MODULES.filter((m) => m.portal === 'Admin Dashboard');
    }
    if (selectedUser.role === 'REVIEWER' || selectedUser.role === 'AUDITOR') {
      return DASHBOARD_MODULES.filter((m) => m.portal === 'Reviewer & SEO');
    }
    if (selectedUser.role === 'SEO_MANAGER' || selectedUser.role === 'SEO_SPECIALIST') {
      return DASHBOARD_MODULES.filter((m) => m.portal === 'Reviewer & SEO');
    }
    return STUDENT_PORTAL_MODULES.map((m) => ({ ...m, portal: 'Student Portal' as const }));
  }, [selectedUser]);

  // Load draft when selectedUser changes
  useEffect(() => {
    if (!selectedUser) return;
    const base: Record<string, boolean> =
      selectedUser.role === 'INSTRUCTOR'
        ? { ...DEFAULT_INSTRUCTOR_MODULES }
        : selectedUser.role === 'STUDENT'
        ? { ...DEFAULT_STUDENT_MODULES }
        : {};
    if (selectedUser.role !== 'INSTRUCTOR' && selectedUser.role !== 'STUDENT') {
      for (const m of modulesForSelectedUser) base[m.key] = true;
    }
    const merged = { ...base, ...(userOverrides[selectedUser.id] || {}) };
    setDraftUserModules(merged);
    setSavedUserSnapshot(merged);
  }, [selectedUser, userOverrides, modulesForSelectedUser]);

  const hasChanges = useMemo(
    () => JSON.stringify(modules) !== JSON.stringify(savedSnapshot),
    [modules, savedSnapshot]
  );

  const hasUserChanges = useMemo(
    () => JSON.stringify(draftUserModules) !== JSON.stringify(savedUserSnapshot),
    [draftUserModules, savedUserSnapshot]
  );

  const filteredModules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return DASHBOARD_MODULES.filter((m) => {
      if (activeTab !== 'ALL' && m.portal !== activeTab) return false;
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.portal.toLowerCase().includes(q)
      );
    });
  }, [activeTab, search]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL') {
        if (roleFilter === 'ADMIN' && !['ADMIN', 'LMS_ADMIN'].includes(u.role)) return false;
        else if (roleFilter === 'REVIEWER' && !['REVIEWER', 'AUDITOR'].includes(u.role)) return false;
        else if (roleFilter === 'SEO' && !['SEO_MANAGER', 'SEO_SPECIALIST'].includes(u.role)) return false;
        else if (!['ADMIN', 'REVIEWER', 'SEO'].includes(roleFilter) && u.role !== roleFilter) return false;
      }
      if (!q) return true;
      return u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
    });
  }, [users, roleFilter, userSearch]);

  const enabledCount = useMemo(
    () => Object.values(modules).filter(Boolean).length,
    [modules]
  );

  const handleToggle = (key: string) => {
    if (!isSuperAdmin) return;
    setModules((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleUserModuleToggle = (key: string) => {
    if (!isSuperAdmin || !selectedUser) return;
    setDraftUserModules((prev) => ({ ...prev, [key]: prev[key] === false }));
  };

  const handleEnableAll = () => {
    if (!isSuperAdmin) return;
    setModules({ ...DEFAULT_MODULE_VISIBILITY });
  };

  const handleDisableOptional = () => {
    if (!isSuperAdmin) return;
    const essential = new Set([
      'admin.courses',
      'admin.students',
      'admin.instructors',
      'admin.enrollments',
      'superadmin.courses',
      'superadmin.students',
      'portal.instructor',
      'portal.student'
    ]);
    const next: Record<string, boolean> = {};
    for (const m of DASHBOARD_MODULES) {
      next[m.key] = essential.has(m.key);
    }
    setModules(next);
  };

  const handleSave = async () => {
    if (!isSuperAdmin) return;
    setIsSaving(true);
    try {
      const res = await fetch('/api/super-admin/module-permissions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modules })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save permissions');
      setModules(data.modules);
      setSavedSnapshot(data.modules);
      showToast({
        title: 'Global Permissions Saved',
        description: `${Object.values(data.modules).filter(Boolean).length} of ${DASHBOARD_MODULES.length} modules are visible.`,
        type: 'success'
      });
      onSaved?.();
      window.dispatchEvent(new CustomEvent('morena_dashboard_modules_updated', { detail: data.modules }));
    } catch (err: any) {
      showToast({
        title: 'Save Failed',
        description: err.message || 'Could not update module visibility.',
        type: 'error'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveUserModules = async () => {
    if (!isSuperAdmin || !selectedUser) return;
    setIsSavingUser(true);
    try {
      const res = await fetch('/api/super-admin/user-module-permissions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: selectedUser.id, modules: draftUserModules })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save user permissions');
      setUserOverrides((prev) => ({ ...prev, [selectedUser.id]: data.modules }));
      setSavedUserSnapshot(data.modules);
      showToast({
        title: 'User Permissions Saved',
        description: `Updated dashboard modules for ${selectedUser.name}.`,
        type: 'success'
      });
      window.dispatchEvent(new CustomEvent('morena_user_modules_updated', { detail: data }));
    } catch (err: any) {
      showToast({
        title: 'Save Failed',
        description: err.message || 'Could not save user permissions.',
        type: 'error'
      });
    } finally {
      setIsSavingUser(false);
    }
  };

  if (currentUser && !isSuperAdmin) {
    return (
      <div className="max-w-xl mx-auto mt-12 bg-surface-container-lowest border border-outline-variant rounded-2xl p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 flex items-center justify-center mx-auto">
          <Icon name="lock" size={24} />
        </div>
        <h2 className="text-lg font-extrabold text-on-surface">Super Admin Access Required</h2>
        <p className="text-sm text-on-surface-variant">
          Only a Super Administrator can control dashboard module visibility across portals.
        </p>
        <Link
          href={backHref}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
        >
          Back to Dashboard
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Clean Header */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Icon name="tune" size={22} />
          </div>
          <div>
            <h1 className="text-xl font-extrabold text-on-surface tracking-tight">
              Dashboard Module Permissions
            </h1>
            <p className="text-xs text-on-surface-variant mt-0.5">
              Control which modules each Instructor, Admin, or Portal user can see when logged in.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Mode Switcher */}
          <div className="inline-flex p-1 rounded-xl bg-surface-container border border-outline-variant">
            <button
              type="button"
              onClick={() => setViewMode('PER_USER')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                viewMode === 'PER_USER'
                  ? 'bg-primary text-on-primary shadow-2xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Per-User / Instructor
            </button>
            <button
              type="button"
              onClick={() => setViewMode('GLOBAL')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                viewMode === 'GLOBAL'
                  ? 'bg-primary text-on-primary shadow-2xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Global Modules ({enabledCount}/{DASHBOARD_MODULES.length})
            </button>
          </div>

          <Link
            href={adminRolesHref}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-on-surface transition-colors"
          >
            <Icon name="admin_panel_settings" size={16} />
            <span>Admin Roles</span>
          </Link>
        </div>
      </div>

      {viewMode === 'PER_USER' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Panel: User Picker (Instructors, Admins, Reviewers, SEO, Students) */}
          <div className="lg:col-span-4 bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 space-y-3 flex flex-col max-h-[680px]">
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'INSTRUCTOR', label: 'Instructors' },
                  { id: 'ADMIN', label: 'Admins' },
                  { id: 'REVIEWER', label: 'Auditors' },
                  { id: 'SEO', label: 'SEO' },
                  { id: 'STUDENT', label: 'Students' },
                  { id: 'ALL', label: 'All' }
                ].map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setRoleFilter(r.id);
                      const first = users.find((u) => {
                        if (r.id === 'ALL') return true;
                        if (r.id === 'ADMIN') return ['ADMIN', 'LMS_ADMIN'].includes(u.role);
                        if (r.id === 'REVIEWER') return ['REVIEWER', 'AUDITOR'].includes(u.role);
                        if (r.id === 'SEO') return ['SEO_MANAGER', 'SEO_SPECIALIST'].includes(u.role);
                        return u.role === r.id;
                      });
                      if (first) setSelectedUserId(first.id);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                      roleFilter === r.id
                        ? 'bg-primary text-on-primary'
                        : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Icon
                  name="search"
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-outline"
                />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search person by name or email..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-outline-variant bg-surface text-xs text-on-surface focus:outline-none focus:border-primary"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {isLoading ? (
                <div className="py-10 text-center text-xs text-on-surface-variant">Loading users...</div>
              ) : filteredUsers.length === 0 ? (
                <div className="py-10 text-center text-xs text-on-surface-variant">No users found.</div>
              ) : (
                filteredUsers.map((u) => {
                  const isSelected = u.id === selectedUserId;
                  const ov = userOverrides[u.id] || {};
                  const hiddenCount = Object.values(ov).filter((v) => v === false).length;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => setSelectedUserId(u.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-2 cursor-pointer ${
                        isSelected
                          ? 'bg-primary/10 border-primary text-on-surface'
                          : 'bg-surface border-outline-variant/60 hover:bg-surface-container-low'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold truncate text-on-surface">{u.name}</div>
                        <div className="text-[11px] text-on-surface-variant truncate">{u.email}</div>
                      </div>
                      <div className="flex flex-col items-end shrink-0 gap-1">
                        <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant">
                          {u.role}
                        </span>
                        {hiddenCount > 0 && (
                          <span className="text-[10px] font-bold text-amber-600">
                            {hiddenCount} hidden
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Panel: Module Toggles for Selected Person */}
          <div className="lg:col-span-8 bg-surface-container-lowest border border-outline-variant rounded-2xl p-5 space-y-4">
            {!selectedUser ? (
              <div className="py-16 text-center text-xs text-on-surface-variant">
                Select a person on the left to configure their visible dashboard modules.
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-outline-variant/70">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-extrabold text-on-surface">{selectedUser.name}</h2>
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                        {selectedUser.role}
                      </span>
                    </div>
                    <p className="text-xs text-on-surface-variant mt-0.5">{selectedUser.email}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const allOn: Record<string, boolean> = {};
                        for (const m of modulesForSelectedUser) allOn[m.key] = true;
                        setDraftUserModules(allOn);
                      }}
                      className="px-3 py-1.5 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold cursor-pointer"
                    >
                      Enable All
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const allOff: Record<string, boolean> = {};
                        for (const m of modulesForSelectedUser) {
                          allOff[m.key] = m.key.endsWith('.dashboard');
                        }
                        setDraftUserModules(allOff);
                      }}
                      className="px-3 py-1.5 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-on-surface-variant cursor-pointer"
                    >
                      Dashboard Only
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveUserModules}
                      disabled={isSavingUser || !hasUserChanges}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-extrabold shadow-sm disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Icon name={isSavingUser ? 'sync' : 'save'} size={15} className={isSavingUser ? 'animate-spin' : ''} />
                      <span>{isSavingUser ? 'Saving...' : hasUserChanges ? 'Save User Access' : 'Saved'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {modulesForSelectedUser.map((mod) => {
                    const enabled = draftUserModules[mod.key] !== false;
                    return (
                      <div
                        key={mod.key}
                        onClick={() => handleUserModuleToggle(mod.key)}
                        className={`flex items-start justify-between gap-3 p-3.5 rounded-2xl border transition-all cursor-pointer select-none ${
                          enabled
                            ? 'bg-surface border-outline-variant hover:border-primary/50'
                            : 'bg-surface-container-low/50 border-outline-variant/60 opacity-65 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                              enabled ? 'bg-primary/10 text-primary' : 'bg-surface-container text-outline'
                            }`}
                          >
                            <Icon name={mod.icon} size={17} />
                          </div>
                          <div className="min-w-0">
                            <h3 className="text-xs font-extrabold text-on-surface truncate">{mod.label}</h3>
                            <p className="text-[11px] text-on-surface-variant leading-snug mt-0.5">
                              {mod.description}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleUserModuleToggle(mod.key);
                          }}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer mt-0.5 ${
                            enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                              enabled ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* Global Portal Modules Tab */
        <div className="bg-surface-container-lowest border border-outline-variant rounded-2xl p-4 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {PORTAL_TABS.map((tab) => {
                const active = activeTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      active
                        ? 'bg-primary text-on-primary shadow-2xs'
                        : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {tab === 'ALL' ? 'All Dashboards' : tab}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Icon
                  name="search"
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-outline"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search modules..."
                  className="pl-9 pr-3 py-1.5 rounded-xl border border-outline-variant bg-surface text-xs text-on-surface focus:outline-none focus:border-primary w-48"
                />
              </div>

              <button
                type="button"
                onClick={handleEnableAll}
                className="px-3 py-1.5 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-on-surface cursor-pointer"
              >
                Show All
              </button>
              <button
                type="button"
                onClick={handleDisableOptional}
                className="px-3 py-1.5 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-on-surface-variant cursor-pointer"
              >
                Essential Only
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={isSaving || !hasChanges}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-extrabold shadow-sm disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
              >
                <Icon name={isSaving ? 'sync' : 'save'} size={15} className={isSaving ? 'animate-spin' : ''} />
                <span>{isSaving ? 'Saving...' : hasChanges ? 'Save Global' : 'Saved'}</span>
              </button>
            </div>
          </div>

          {isLoading ? (
            <div className="py-12 text-center text-xs text-on-surface-variant flex items-center justify-center gap-2">
              <Icon name="sync" size={18} className="animate-spin text-primary" />
              <span>Loading dashboard permissions...</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredModules.map((mod) => {
                const enabled = modules[mod.key] !== false;
                return (
                  <div
                    key={mod.key}
                    onClick={() => handleToggle(mod.key)}
                    className={`flex items-start justify-between gap-3 p-4 rounded-2xl border transition-all cursor-pointer select-none ${
                      enabled
                        ? 'bg-surface border-outline-variant hover:border-primary/50'
                        : 'bg-surface-container-low/50 border-outline-variant/60 opacity-70 hover:opacity-100'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                          enabled ? 'bg-primary/10 text-primary' : 'bg-surface-container text-outline'
                        }`}
                      >
                        <Icon name={mod.icon} size={18} />
                      </div>
                      <div className="min-w-0">
                        <span className="text-[10px] font-mono uppercase tracking-wider text-outline font-bold block">
                          {mod.portal}
                        </span>
                        <h3 className="text-xs font-extrabold text-on-surface truncate mt-0.5">
                          {mod.label}
                        </h3>
                        <p className="text-[11px] text-on-surface-variant leading-snug mt-1">
                          {mod.description}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggle(mod.key);
                      }}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer mt-1 ${
                        enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                          enabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
