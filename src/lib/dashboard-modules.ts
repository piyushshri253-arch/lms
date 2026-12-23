export type DashboardPortalGroup =
  | 'Admin Dashboard'
  | 'Super Admin'
  | 'Instructor Portal'
  | 'Student Portal'
  | 'Reviewer & SEO';

export interface DashboardModuleDef {
  key: string;
  label: string;
  description: string;
  portal: DashboardPortalGroup;
  icon: string;
}

export const DASHBOARD_MODULES: DashboardModuleDef[] = [
  // Admin Dashboard Modules
  {
    key: 'admin.hierarchy',
    label: 'Team Org Chart & Hierarchy',
    description: 'Organization reporting tree and admin hierarchy chart.',
    portal: 'Admin Dashboard',
    icon: 'account_tree'
  },
  {
    key: 'admin.admins',
    label: 'Manage Admins',
    description: 'Create admin accounts and assign granular role permissions.',
    portal: 'Admin Dashboard',
    icon: 'admin_panel_settings'
  },
  {
    key: 'admin.finance',
    label: 'Accounts & Finance',
    description: 'Financial overview, payouts, bank details, TDS, GST & reports.',
    portal: 'Admin Dashboard',
    icon: 'account_balance_wallet'
  },
  {
    key: 'admin.students',
    label: 'Students Directory',
    description: 'Student list, add/import students and student groups.',
    portal: 'Admin Dashboard',
    icon: 'school'
  },
  {
    key: 'admin.instructors',
    label: 'Instructors & Auditors',
    description: 'Instructor directory, bank approvals and course auditors.',
    portal: 'Admin Dashboard',
    icon: 'groups'
  },
  {
    key: 'admin.courses',
    label: 'Courses & Curriculum',
    description: 'All courses, course builder, approvals, categories & reviews.',
    portal: 'Admin Dashboard',
    icon: 'menu_book'
  },
  {
    key: 'admin.enrollments',
    label: 'Enrollments',
    description: 'Active, completed and pending student enrollments.',
    portal: 'Admin Dashboard',
    icon: 'how_to_reg'
  },
  {
    key: 'admin.payments',
    label: 'Payments & Transactions',
    description: 'Orders, invoices, revenue reports and refund requests.',
    portal: 'Admin Dashboard',
    icon: 'payments'
  },
  {
    key: 'admin.certificates',
    label: 'Certificates',
    description: 'Issued certificates, templates and verification.',
    portal: 'Admin Dashboard',
    icon: 'workspace_premium'
  },
  {
    key: 'admin.announcements',
    label: 'Announcements',
    description: 'Platform notices for students, faculty and scheduled queue.',
    portal: 'Admin Dashboard',
    icon: 'campaign'
  },
  {
    key: 'admin.support',
    label: 'Support & Helpdesk',
    description: 'Support tickets, payment/bank issues and faculty/student helpdesk.',
    portal: 'Admin Dashboard',
    icon: 'support_agent'
  },
  {
    key: 'admin.notifications',
    label: 'Notifications',
    description: 'Admin notification center and real-time alerts.',
    portal: 'Admin Dashboard',
    icon: 'notifications'
  },
  {
    key: 'admin.reports',
    label: 'Reports & Analytics',
    description: 'Student progress, course performance and revenue analytics.',
    portal: 'Admin Dashboard',
    icon: 'bar_chart'
  },
  {
    key: 'admin.coupons',
    label: 'Coupons & Discounts',
    description: 'Promo codes and discount campaigns.',
    portal: 'Admin Dashboard',
    icon: 'sell'
  },
  {
    key: 'admin.settings',
    label: 'Platform Settings',
    description: 'General LMS configuration and system settings.',
    portal: 'Admin Dashboard',
    icon: 'settings'
  },

  // Super Admin Modules
  {
    key: 'superadmin.hierarchy',
    label: 'SuperAdmin Org Hierarchy',
    description: 'Master team org chart and hierarchy view.',
    portal: 'Super Admin',
    icon: 'account_tree'
  },
  {
    key: 'superadmin.admins',
    label: 'Tenant Organizations & Admins',
    description: 'Organization management and super-admin controls.',
    portal: 'Super Admin',
    icon: 'domain'
  },
  {
    key: 'superadmin.students',
    label: 'Master Student Directory',
    description: 'Platform-wide student directory and inspector.',
    portal: 'Super Admin',
    icon: 'school'
  },
  {
    key: 'superadmin.instructors',
    label: 'Faculty & Auditors',
    description: 'Instructor onboarding and auditor management.',
    portal: 'Super Admin',
    icon: 'groups'
  },
  {
    key: 'superadmin.finance',
    label: 'Master Accounts & Finance',
    description: 'Full financial ledger, payouts, GST, TDS & gateway fees.',
    portal: 'Super Admin',
    icon: 'account_balance_wallet'
  },
  {
    key: 'superadmin.courses',
    label: 'Master Courses & Categories',
    description: 'All courses, certificates and category taxonomy.',
    portal: 'Super Admin',
    icon: 'menu_book'
  },
  {
    key: 'superadmin.commerce',
    label: 'Orders, Refunds & Coupons',
    description: 'Order history, refund processing and promo coupons.',
    portal: 'Super Admin',
    icon: 'receipt_long'
  },
  {
    key: 'superadmin.support',
    label: 'Master Support Desk',
    description: 'Cross-portal support tickets and escalation queue.',
    portal: 'Super Admin',
    icon: 'support_agent'
  },
  {
    key: 'superadmin.system',
    label: 'System Health, Email & Audit',
    description: 'SMTP config, system health checks and audit trail logs.',
    portal: 'Super Admin',
    icon: 'health_and_safety'
  },

  // Other Portals
  {
    key: 'portal.instructor',
    label: 'Instructor Portal',
    description: 'Course builder, instructor analytics and payout requests.',
    portal: 'Instructor Portal',
    icon: 'co_present'
  },
  {
    key: 'portal.student',
    label: 'Student Learning & Certificates',
    description: 'My learning dashboard, course player and PDF certificates.',
    portal: 'Student Portal',
    icon: 'local_library'
  },
  {
    key: 'portal.reviewer',
    label: 'Audit Studio (QA)',
    description: 'Course quality review and auditor approval workspace.',
    portal: 'Reviewer & SEO',
    icon: 'verified'
  },
  {
    key: 'portal.seo',
    label: 'SEO & Marketing Portal',
    description: 'Search Console, GA4 analytics, SEO tasks and team tools.',
    portal: 'Reviewer & SEO',
    icon: 'trending_up'
  }
];

export const DEFAULT_MODULE_VISIBILITY: Record<string, boolean> = Object.fromEntries(
  DASHBOARD_MODULES.map((m) => [m.key, true])
);

export interface PortalModuleItem {
  key: string;
  label: string;
  description: string;
  icon: string;
}

export const INSTRUCTOR_PORTAL_MODULES: PortalModuleItem[] = [
  { key: 'instructor.dashboard', label: 'Dashboard', description: 'Instructor overview & key stats.', icon: 'dashboard' },
  { key: 'instructor.profile', label: 'My Profile', description: 'Bio, avatar, and personal info.', icon: 'person' },
  { key: 'instructor.courses', label: 'My Courses', description: 'View and manage authored courses.', icon: 'menu_book' },
  { key: 'instructor.create_course', label: 'Create Course', description: 'Course builder to create new courses.', icon: 'add_circle' },
  { key: 'instructor.course_versions', label: 'Course Versions', description: 'Draft versions & update history.', icon: 'account_tree' },
  { key: 'instructor.course_seo', label: 'Courses SEO & Ads', description: 'SEO metadata & ad settings.', icon: 'public' },
  { key: 'instructor.questions', label: 'Student Q&A', description: 'Answer student questions on courses.', icon: 'forum' },
  { key: 'instructor.announcements', label: 'Announcements', description: 'Post updates to enrolled students.', icon: 'campaign' },
  { key: 'instructor.students', label: 'Students', description: 'View enrolled students list.', icon: 'groups' },
  { key: 'instructor.bank_details', label: 'Bank Details', description: 'Manage payout bank & KYC details.', icon: 'account_balance' },
  { key: 'instructor.earnings', label: 'Earnings', description: 'View revenue & transaction history.', icon: 'payments' },
  { key: 'instructor.payouts', label: 'Payouts', description: 'View and request instructor payouts.', icon: 'account_balance_wallet' },
  { key: 'instructor.notifications', label: 'Notifications', description: 'Real-time alerts and updates.', icon: 'notifications' },
  { key: 'instructor.support', label: 'Support & Help', description: 'Raise and track support tickets.', icon: 'support_agent' },
  { key: 'instructor.settings', label: 'Settings', description: 'Account & portal preferences.', icon: 'settings' }
];

export const DEFAULT_INSTRUCTOR_MODULES: Record<string, boolean> = Object.fromEntries(
  INSTRUCTOR_PORTAL_MODULES.map((m) => [m.key, true])
);

export const STUDENT_PORTAL_MODULES: PortalModuleItem[] = [
  { key: 'student.dashboard', label: 'Dashboard', description: 'Student overview & quick stats.', icon: 'dashboard' },
  { key: 'student.my_learning', label: 'My Learning / My Courses', description: 'Enrolled courses and learning progress.', icon: 'school' },
  { key: 'student.explore', label: 'Explore Courses', description: 'Browse course catalog.', icon: 'explore' },
  { key: 'student.wishlist', label: 'Wishlist', description: 'Saved wishlist courses.', icon: 'favorite' },
  { key: 'student.continue', label: 'Continue Learning', description: 'In-progress courses tab & resume.', icon: 'play_circle' },
  { key: 'student.questions', label: 'Ask Instructor (Q&A)', description: 'Course Q&A and instructor discussions.', icon: 'forum' },
  { key: 'student.certificates', label: 'Certificates', description: 'Earned completion certificates & PDF links.', icon: 'workspace_premium' },
  { key: 'student.reviews', label: 'My Reviews', description: 'Course ratings and reviews.', icon: 'star' },
  { key: 'student.orders', label: 'Orders & Receipts', description: 'Purchase history and GST invoices.', icon: 'receipt_long' },
  { key: 'student.notifications', label: 'Notifications', description: 'Course announcements & alerts.', icon: 'notifications' },
  { key: 'student.profile', label: 'Profile', description: 'Student personal profile details.', icon: 'person' },
  { key: 'student.settings', label: 'Settings', description: 'Account and security preferences.', icon: 'settings' }
];

export const DEFAULT_STUDENT_MODULES: Record<string, boolean> = Object.fromEntries(
  STUDENT_PORTAL_MODULES.map((m) => [m.key, true])
);

