'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useApp } from './AppContext';
import {
  hasAdminPermission,
  hasAnyAdminPermission,
  extractUserPermissions,
  AdminPermissionKey
} from '@/lib/admin-permissions';
import { DEFAULT_MODULE_VISIBILITY } from '@/lib/dashboard-modules';

export interface Facility {
  id: string;
  name: string;
  slug: string;
  role?: string;
}

interface AdminContextType {
  activeFacility: Facility | null;
  facilities: Facility[];
  isLoadingFacilities: boolean;
  switchFacility: (facilityId: string) => void;
  permissions: string[];
  isSuperAdmin: boolean;
  isAdmin: boolean;
  hasPermission: (key: AdminPermissionKey | string) => boolean;
  hasAnyPermission: (keys: Array<AdminPermissionKey | string>) => boolean;
  moduleVisibility: Record<string, boolean>;
  isModuleVisible: (moduleKey?: string) => boolean;
  refreshFacilities: () => Promise<void>;
}

const defaultCompanyFacility: Facility = {
  id: 'main',
  name: 'MORENA TEACH LMS',
  slug: 'morena-teach'
};

const AdminContext = createContext<AdminContextType | undefined>(undefined);

export const AdminProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { currentUser } = useApp();

  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';
  const isAdmin = isSuperAdmin || currentUser?.role === 'ADMIN';

  // Extract user permissions
  const permissions = extractUserPermissions(currentUser);
  const [moduleVisibility, setModuleVisibility] = useState<Record<string, boolean>>({
    ...DEFAULT_MODULE_VISIBILITY
  });

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    fetch('/api/super-admin/user-module-permissions?self=1')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.modules) {
          setModuleVisibility(data.modules);
        }
      })
      .catch(() => {});

    const handleUpdated = (e: Event) => {
      const detail = (e as CustomEvent<Record<string, boolean>>).detail;
      if (detail && typeof detail === 'object') {
        setModuleVisibility(detail);
      }
    };
    window.addEventListener('morena_dashboard_modules_updated', handleUpdated);
    return () => {
      active = false;
      window.removeEventListener('morena_dashboard_modules_updated', handleUpdated);
    };
  }, [currentUser?.id]);

  const isModuleVisible = (moduleKey?: string) => {
    if (!moduleKey) return true;
    return moduleVisibility[moduleKey] !== false;
  };

  const hasPerm = (key: AdminPermissionKey | string) => {
    return hasAdminPermission(currentUser, key);
  };

  const hasAnyPerm = (keys: Array<AdminPermissionKey | string>) => {
    return hasAnyAdminPermission(currentUser, keys);
  };

  const dummyRefresh = async () => {};

  return (
    <AdminContext.Provider
      value={{
        activeFacility: defaultCompanyFacility,
        facilities: [defaultCompanyFacility],
        isLoadingFacilities: false,
        switchFacility: () => {},
        permissions,
        isSuperAdmin,
        isAdmin,
        hasPermission: hasPerm,
        hasAnyPermission: hasAnyPerm,
        moduleVisibility,
        isModuleVisible,
        refreshFacilities: dummyRefresh
      }}
    >
      {children}
    </AdminContext.Provider>
  );
};

export const useAdmin = (): AdminContextType => {
  const context = useContext(AdminContext);
  if (!context) {
    throw new Error('useAdmin must be used within an AdminProvider');
  }
  return context;
};
