import React from 'react';
import { DashboardModulePermissionsView } from '@/components/admin/DashboardModulePermissionsView';

export default function SuperAdminDashboardPermissionsPage() {
  return (
    <DashboardModulePermissionsView
      backHref="/super-admin"
      adminRolesHref="/super-admin/admins"
    />
  );
}
