import React from 'react';
import { DashboardModulePermissionsView } from '@/components/admin/DashboardModulePermissionsView';

export default function AdminDashboardPermissionsPage() {
  return (
    <DashboardModulePermissionsView
      backHref="/admin"
      adminRolesHref="/admin/admins"
    />
  );
}
