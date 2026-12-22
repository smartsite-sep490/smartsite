import { registerFeatureCatalog } from '../../../i18n/feature-catalog-registry';

export const ZONE_PERMISSIONS_EN = {
  'zoneAccessWorkflow.onlyEnrolled': 'Only workers with active Face enrollment',
  'zoneAccessWorkflow.faceEnrollmentOnly':
    'Enrollment status does not prove identity, Safety consent, or entry permission. Keep the enrolled Worker’s Safety/Zone consent and permissions current.',
  'zoneAccessWorkflow.noEnrolled':
    'No active Face enrollment is available in this Site scope. Enroll the Worker first, or turn off the filter to manage assignments.',
  'zoneAccessWorkflow.representativeGrantsWorker':
    'The Site Manager grants the Contractor Zone and approves Site assignments. The assigned Contractor Representative grants individual Worker access below.',
  'zoneAccessWorkflow.reselectGrant':
    'Select an approved assignment and Contractor permission for this Worker and Zone, with matching validity dates.',
  'zoneAccessWorkflow.guideTitle': 'Face enrollment vs. Zone permission',
  'zoneAccessWorkflow.guideBody':
    'Face enrollment and consent identify a worker only when confirmed; they never grant Restricted Zone access. Effective entry requires an approved Site assignment, an active Contractor Zone permission, and a bounded Worker or Team Zone permission evaluated by Backend.',
  'zoneAccessWorkflow.safetyReviewAction': 'Confirm safety review',
  'zoneAccessWorkflow.safetyReviewing': 'Recording safety review…',
  'zoneAccessWorkflow.noApprovedAssignmentsHint':
    'No approved Site assignment yet. Submit a Site assignment request and wait for Site Manager approval before granting a Worker Zone permission.',
  'zoneAccessWorkflow.noActiveContractorPermissionsHint':
    'No active Contractor Zone permission is available for this assignment. Wait for the Site Manager to grant the Contractor Zone interval first.',
  'zoneAccessWorkflow.safetyReadOnlyTitle': 'Safety Officer Zone Audit Scope',
  'zoneAccessWorkflow.safetyReadOnlyBody':
    'Pending Worker Zone assignment requests are currently returned only to Site Manager and Contractor Representative accounts. Site Managers can approve or reject requests directly, and Safety review is available here when an account also holds site access-setup scope. Below you can audit Backend Zone entry decisions for this site.',
  'zoneAccessWorkflow.openWorkerDocuments': 'Review worker documents',
  'zoneAccessWorkflow.openRestrictedZones': 'Open Restricted Zones',
  'zoneAccessWorkflow.switchAuthorizedSite': 'Switch to an authorized site',
  'zoneAccessWorkflow.siteUnavailableHint': 'Select one of your assigned sites to continue.',
  'zoneAccessWorkflow.statusCardTitle': 'Face registration vs. Zone access status',
  'zoneAccessWorkflow.faceColumnTitle': 'Face registration & consent',
  'zoneAccessWorkflow.zoneColumnTitle': 'Configured Zone permissions',
  'zoneAccessWorkflow.faceLoading': 'Loading Face profile status…',
  'zoneAccessWorkflow.faceUnavailable': 'Face profile status is temporarily unavailable.',
  'zoneAccessWorkflow.faceRestricted': 'Restricted to assigned Contractor Representative',
  'zoneAccessWorkflow.faceRestrictedDetail':
    'Face profile details are available only to an assigned Contractor Representative for active workers in their contractor scope. Face registration never grants Zone access.',
  'zoneAccessWorkflow.faceNotEnrolled': 'Not enrolled',
  'zoneAccessWorkflow.faceRegisteredCurrent': 'Registered (current policy {{version}})',
  'zoneAccessWorkflow.faceRegisteredOlder': 'Registered (older policy {{version}})',
  'zoneAccessWorkflow.faceZoneConsentUnavailable': 'Zone consent opt-in: status unavailable',
  'zoneAccessWorkflow.faceRevoked': 'Revoked',
  'zoneAccessWorkflow.faceDeleted': 'Deleted',
  'zoneAccessWorkflow.faceNeedsReenroll': 'Re-enrollment required',
  'zoneAccessWorkflow.faceRegisteredCurrentDetail':
    'Face profile is registered under current policy {{version}}, but Restricted Zone consent opt-in status is unavailable from this profile endpoint. Confirm explicit Restricted Zone opt-in on the enrollment screen; Backend verifies active consent at entry time, and Face registration never grants Zone access.',
  'zoneAccessWorkflow.faceRegisteredOlderDetail':
    'Face profile is registered under older policy {{version}}, and Restricted Zone consent opt-in status is unavailable from this profile endpoint. Re-enroll under v2.0-2026 with explicit worker opt-in on the enrollment screen; Backend verifies active consent at entry time, and Face registration never grants Zone access.',
  'zoneAccessWorkflow.faceNotReadyDetail':
    "No active Face profile. Enroll the worker's Face with explicit personal opt-in on the enrollment screen before using Face verification; Face registration still never grants Zone access.",
  'zoneAccessWorkflow.zoneLoading': 'Loading Zone permission status…',
  'zoneAccessWorkflow.zoneUnavailable': 'Zone permission status is temporarily unavailable.',
  'zoneAccessWorkflow.zoneConfiguredBadge': 'Configured ({{count}})',
  'zoneAccessWorkflow.zoneNotGrantedBadge': 'No active Worker Zone permission',
  'zoneAccessWorkflow.zoneConfiguredDetail':
    'Configured Worker Zone permissions: {{zones}}. Configured permissions do not mean entry is Allowed — Backend makes the final entry decision including team permissions, active intervals, and any DENY overrides.',
  'zoneAccessWorkflow.nextActionLabel': 'Next step:',
  'zoneAccessWorkflow.nextActionAwaitContractorZone':
    'Wait for the Site Manager to grant a Contractor Zone permission for this contractor.',
  'zoneAccessWorkflow.nextActionRequestAssignment':
    'Submit a Site assignment request for this worker so the Site Manager can review it.',
  'zoneAccessWorkflow.nextActionAwaitManagerApproval':
    'Site assignment request is {{status}}. Wait for Site Manager approval before granting a Worker Zone permission.',
  'zoneAccessWorkflow.nextActionGrantWorkerZone':
    "Site assignment is approved. Grant a bounded Worker Zone permission (or assign the worker's team to the zone).",
  'zoneAccessWorkflow.nextActionConfigured':
    'Keep worker Face consent (v2.0-2026 Restricted Zone opt-in) and permission windows up to date; entry is always decided by Backend.',
  'zoneAccessWorkflow.nextActionWorkerUnavailable':
    'This worker is not available in the current site contractor scope.',
  'zoneAccessWorkflow.openZonePermissionsLink': 'Manage Zone Permissions',
  'zoneAccessWorkflow.openFaceEnrollmentLink': 'Manage Face Enrollment',
  'zoneAccessWorkflow.backToCameraSetup': 'Back to camera setup',
  'zoneAccessWorkflow.selectedZoneScope': 'Selected zone: {{zone}}',
  'zoneAccessWorkflow.allZonesScopeHint':
    'Showing all zones at this Site. Select a Zone above to check or grant access for one specific Zone.',
  'zoneAccessWorkflow.registeredWorkersForZoneTitle': 'Face-registered workers for {{zone}}',
  'zoneAccessWorkflow.registeredWorkersForSiteTitle': 'Face-registered workers at this Site',
  'zoneAccessWorkflow.registeredWorkersSummary':
    '{{enrolled}} face-registered · {{configured}} configured · {{needsSetup}} need setup',
  'zoneAccessWorkflow.registeredWorkersDisclaimer':
    'Select a registered worker to inspect or configure access. Face enrollment never grants Zone entry on its own.',
  'zoneAccessWorkflow.registeredWorkerStatusConfigured': 'Configured',
  'zoneAccessWorkflow.registeredWorkerStatusReadyToGrant': 'Ready to grant',
  'zoneAccessWorkflow.registeredWorkerStatusAwaitingApproval': 'Awaiting approval',
  'zoneAccessWorkflow.registeredWorkerStatusNeedsAssignment': 'Needs assignment',
  'zoneAccessWorkflow.registeredWorkerStatusNeedsContractorZone': 'Needs Contractor Zone',
  'zoneAccessWorkflow.registeredWorkerStatusUnavailable': 'Unavailable',
} as const;

export const ZONE_PERMISSIONS_VI: Record<keyof typeof ZONE_PERMISSIONS_EN, string> = {
  'zoneAccessWorkflow.onlyEnrolled': 'Chỉ công nhân có đăng ký khuôn mặt đang hoạt động',
  'zoneAccessWorkflow.faceEnrollmentOnly':
    'Đã đăng ký mặt không đồng nghĩa đã nhận diện hay có quyền. Cần duy trì đồng ý dùng mặt cho Safety/Zone và thời hạn quyền của công nhân.',
  'zoneAccessWorkflow.noEnrolled':
    'Chưa có hồ sơ mặt đang hoạt động trong phạm vi công trường này. Đăng ký mặt trước hoặc tắt bộ lọc để quản lý phân công.',
  'zoneAccessWorkflow.representativeGrantsWorker':
    'Quản lý công trường cấp quyền khu vực cho nhà thầu và duyệt phân công. Đại diện nhà thầu phụ trách cấp quyền cho từng công nhân ở form dưới.',
  'zoneAccessWorkflow.reselectGrant':
    'Chọn lại phân công đã duyệt và quyền nhà thầu đúng công nhân, khu vực và thời hạn.',
  'zoneAccessWorkflow.guideTitle': 'Đăng ký khuôn mặt và phân quyền khu vực',
  'zoneAccessWorkflow.guideBody':
    'Đăng ký khuôn mặt và xác nhận đồng ý chỉ phục vụ nhận diện công nhân khi có đồng ý, không tự động cấp quyền vào khu vực hạn chế. Quyền vào khu vực hiệu lực yêu cầu phân công công trường đã duyệt, quyền khu vực nhà thầu còn hiệu lực và quyền khu vực công nhân hoặc tổ đội do hệ thống đối chiếu.',
  'zoneAccessWorkflow.safetyReviewAction': 'Xác nhận kiểm tra an toàn',
  'zoneAccessWorkflow.safetyReviewing': 'Đang ghi nhận kiểm tra an toàn…',
  'zoneAccessWorkflow.noApprovedAssignmentsHint':
    'Chưa có phân công công trường nào được duyệt. Hãy gửi đề nghị phân công và chờ Quản lý công trường phê duyệt trước khi cấp quyền khu vực cho công nhân.',
  'zoneAccessWorkflow.noActiveContractorPermissionsHint':
    'Chưa có quyền khu vực nhà thầu còn hiệu lực cho phân công này. Hãy chờ Quản lý công trường cấp khoảng thời gian khu vực cho nhà thầu trước.',
  'zoneAccessWorkflow.safetyReadOnlyTitle':
    'Phạm vi theo dõi phân quyền khu vực của Cán bộ an toàn',
  'zoneAccessWorkflow.safetyReadOnlyBody':
    'Danh sách đề nghị phân công khu vực hiện chỉ được trả về cho Quản lý công trường và Đại diện nhà thầu. Quản lý công trường có thể phê duyệt hoặc từ chối trực tiếp, còn thao tác xác nhận kiểm tra an toàn khả dụng tại đây khi tài khoản đồng thời có quyền xem cấu hình ra vào công trường. Bên dưới bạn có thể theo dõi lịch sử quyết định vào khu vực của công trường này.',
  'zoneAccessWorkflow.openWorkerDocuments': 'Xét duyệt hồ sơ công nhân',
  'zoneAccessWorkflow.openRestrictedZones': 'Mở giám sát khu vực hạn chế',
  'zoneAccessWorkflow.switchAuthorizedSite': 'Chuyển sang công trường được phân công',
  'zoneAccessWorkflow.siteUnavailableHint':
    'Chọn một công trường được phân công cho tài khoản của bạn để tiếp tục.',
  'zoneAccessWorkflow.statusCardTitle': 'Trạng thái đăng ký khuôn mặt và quyền vào khu vực',
  'zoneAccessWorkflow.faceColumnTitle': 'Đăng ký khuôn mặt & đồng ý',
  'zoneAccessWorkflow.zoneColumnTitle': 'Quyền khu vực đã cấu hình',
  'zoneAccessWorkflow.faceLoading': 'Đang tải trạng thái hồ sơ khuôn mặt…',
  'zoneAccessWorkflow.faceUnavailable': 'Hiện không thể tải trạng thái hồ sơ khuôn mặt.',
  'zoneAccessWorkflow.faceRestricted': 'Chỉ hiển thị cho Đại diện nhà thầu phụ trách',
  'zoneAccessWorkflow.faceRestrictedDetail':
    'Thông tin hồ sơ khuôn mặt chỉ hiển thị cho Đại diện nhà thầu được phân công đối với công nhân đang hoạt động thuộc phạm vi nhà thầu đó. Đăng ký khuôn mặt không tự cấp quyền vào khu vực.',
  'zoneAccessWorkflow.faceNotEnrolled': 'Chưa đăng ký',
  'zoneAccessWorkflow.faceRegisteredCurrent': 'Đã đăng ký (chính sách hiện tại {{version}})',
  'zoneAccessWorkflow.faceRegisteredOlder': 'Đã đăng ký (chính sách cũ {{version}})',
  'zoneAccessWorkflow.faceZoneConsentUnavailable': 'Đồng ý khu vực hạn chế: chưa rõ trạng thái',
  'zoneAccessWorkflow.faceRevoked': 'Đã thu hồi',
  'zoneAccessWorkflow.faceDeleted': 'Đã xóa',
  'zoneAccessWorkflow.faceNeedsReenroll': 'Cần đăng ký lại',
  'zoneAccessWorkflow.faceRegisteredCurrentDetail':
    'Hồ sơ khuôn mặt đã đăng ký theo chính sách hiện tại {{version}}, nhưng API hồ sơ hiện tại không trả về trạng thái tùy chọn đồng ý khu vực hạn chế. Cần xác nhận rõ tùy chọn này trên màn hình đăng ký; hệ thống kiểm tra đồng ý hiện hành tại thời điểm vào khu vực và đăng ký khuôn mặt không tự cấp quyền vào khu vực.',
  'zoneAccessWorkflow.faceRegisteredOlderDetail':
    'Hồ sơ khuôn mặt đang dùng chính sách cũ {{version}} và API hồ sơ hiện tại không trả về trạng thái tùy chọn đồng ý khu vực hạn chế. Cần đăng ký lại theo v2.0-2026 với xác nhận tùy chọn rõ ràng của công nhân trên màn hình đăng ký; hệ thống kiểm tra đồng ý tại thời điểm vào khu vực và đăng ký khuôn mặt không tự cấp quyền vào khu vực.',
  'zoneAccessWorkflow.faceNotReadyDetail':
    'Chưa có hồ sơ khuôn mặt đang hoạt động. Hãy đăng ký khuôn mặt với xác nhận tùy chọn trực tiếp của công nhân trên màn hình đăng ký trước khi đối chiếu; đăng ký khuôn mặt vẫn không tự cấp quyền vào khu vực.',
  'zoneAccessWorkflow.zoneLoading': 'Đang tải trạng thái quyền khu vực…',
  'zoneAccessWorkflow.zoneUnavailable': 'Hiện không thể tải trạng thái quyền khu vực.',
  'zoneAccessWorkflow.zoneConfiguredBadge': 'Đã cấu hình ({{count}})',
  'zoneAccessWorkflow.zoneNotGrantedBadge': 'Chưa có quyền khu vực công nhân',
  'zoneAccessWorkflow.zoneConfiguredDetail':
    'Quyền khu vực công nhân đã cấu hình: {{zones}}. Quyền đã cấu hình không đồng nghĩa đã được phép vào — hệ thống đưa ra quyết định cuối cùng bao gồm quyền tổ đội, thời hạn hiệu lực và mọi quy tắc chặn (DENY).',
  'zoneAccessWorkflow.nextActionLabel': 'Bước tiếp theo:',
  'zoneAccessWorkflow.nextActionAwaitContractorZone':
    'Chờ Quản lý công trường cấp quyền khu vực cho nhà thầu này.',
  'zoneAccessWorkflow.nextActionRequestAssignment':
    'Gửi đề nghị phân công công trường cho công nhân này để Quản lý công trường phê duyệt.',
  'zoneAccessWorkflow.nextActionAwaitManagerApproval':
    'Đề nghị phân công đang ở trạng thái {{status}}. Chờ Quản lý công trường phê duyệt trước khi cấp quyền khu vực cho công nhân.',
  'zoneAccessWorkflow.nextActionGrantWorkerZone':
    'Phân công công trường đã được duyệt. Hãy cấp quyền khu vực cho công nhân trong khung thời gian hợp lệ (hoặc gán khu vực cho tổ đội).',
  'zoneAccessWorkflow.nextActionConfigured':
    'Giữ đồng ý khuôn mặt (tùy chọn khu vực hạn chế v2.0-2026) và thời hạn quyền luôn cập nhật; quyền vào khu vực luôn do hệ thống quyết định.',
  'zoneAccessWorkflow.nextActionWorkerUnavailable':
    'Công nhân này không thuộc phạm vi nhà thầu tại công trường hiện tại.',
  'zoneAccessWorkflow.openZonePermissionsLink': 'Mở phân quyền khu vực',
  'zoneAccessWorkflow.openFaceEnrollmentLink': 'Mở đăng ký khuôn mặt',
  'zoneAccessWorkflow.backToCameraSetup': 'Quay lại thiết lập camera',
  'zoneAccessWorkflow.selectedZoneScope': 'Khu vực đang chọn: {{zone}}',
  'zoneAccessWorkflow.allZonesScopeHint':
    'Đang hiển thị tất cả khu vực tại công trường này. Chọn một khu vực ở trên để kiểm tra hoặc cấp quyền cho từng khu vực.',
  'zoneAccessWorkflow.registeredWorkersForZoneTitle':
    'Công nhân đã đăng ký khuôn mặt cho khu vực {{zone}}',
  'zoneAccessWorkflow.registeredWorkersForSiteTitle':
    'Công nhân đã đăng ký khuôn mặt tại công trường này',
  'zoneAccessWorkflow.registeredWorkersSummary':
    '{{enrolled}} đã đăng ký mặt · {{configured}} đã cấu hình · {{needsSetup}} cần thiết lập',
  'zoneAccessWorkflow.registeredWorkersDisclaimer':
    'Chọn một công nhân đã đăng ký mặt để kiểm tra hoặc cấu hình quyền. Đăng ký khuôn mặt không tự cấp quyền vào khu vực.',
  'zoneAccessWorkflow.registeredWorkerStatusConfigured': 'Đã cấu hình',
  'zoneAccessWorkflow.registeredWorkerStatusReadyToGrant': 'Sẵn sàng cấp quyền',
  'zoneAccessWorkflow.registeredWorkerStatusAwaitingApproval': 'Chờ duyệt phân công',
  'zoneAccessWorkflow.registeredWorkerStatusNeedsAssignment': 'Cần phân công',
  'zoneAccessWorkflow.registeredWorkerStatusNeedsContractorZone': 'Chờ quyền nhà thầu',
  'zoneAccessWorkflow.registeredWorkerStatusUnavailable': 'Không khả dụng',
};

registerFeatureCatalog({
  en: ZONE_PERMISSIONS_EN,
  vi: ZONE_PERMISSIONS_VI,
});
