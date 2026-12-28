import type { Mf06AssessmentResponse } from '@smartsite/contracts';
import {
  hasRegisteredFeatureKey,
  registerFeatureCatalog,
} from '../../i18n/feature-catalog-registry';

export type Mf06ZoneReasonKey = `frameInbox.zoneReason.${Mf06AssessmentResponse['reasonCode']}`;

const ZONE_REASON_EN: Record<Mf06ZoneReasonKey, string> = {
  'frameInbox.zoneReason.IDENTITY_UNAVAILABLE':
    'Unknown person entered the Zone; identity has not been established',
  'frameInbox.zoneReason.AUTHORITY_UNAVAILABLE': 'Authorization service unavailable',
  'frameInbox.zoneReason.MEDIA_UNAVAILABLE': 'Observation media unavailable for check',
  'frameInbox.zoneReason.INVALID_BINDING': 'Observation context binding incomplete',
  'frameInbox.zoneReason.PROFILE_REVOKED': 'Biometric profile revoked (unverified)',
  'frameInbox.zoneReason.SERVICE_DISABLED': 'Zone assessment service disabled',
  'frameInbox.zoneReason.ABORTED': 'Zone check aborted before completion',
  'frameInbox.zoneReason.POLICY_PROHIBITED': 'Entry is prohibited for everyone.',
  'frameInbox.zoneReason.UNAUTHORIZED': 'No active zone authorization recorded',
  'frameInbox.zoneReason.AUTHORIZED': 'The worker had permission to enter this area when recorded.',
  'frameInbox.zoneReason.POLICY_NONE': 'This area has no entry restriction.',
};

const ZONE_REASON_VI: Record<Mf06ZoneReasonKey, string> = {
  'frameInbox.zoneReason.IDENTITY_UNAVAILABLE':
    'Người lạ vào khu vực, chưa xác minh được danh tính',
  'frameInbox.zoneReason.AUTHORITY_UNAVAILABLE':
    'Dịch vụ kiểm tra phân quyền tạm thời không khả dụng',
  'frameInbox.zoneReason.MEDIA_UNAVAILABLE': 'Thiếu ảnh quan sát để kiểm tra phân quyền',
  'frameInbox.zoneReason.INVALID_BINDING': 'Liên kết ngữ cảnh quan sát không hợp lệ',
  'frameInbox.zoneReason.PROFILE_REVOKED': 'Hồ sơ sinh trắc đã thu hồi (chưa xác minh)',
  'frameInbox.zoneReason.SERVICE_DISABLED': 'Dịch vụ đánh giá vùng đang tắt',
  'frameInbox.zoneReason.ABORTED': 'Phiên kiểm tra vùng bị hủy trước khi hoàn tất',
  'frameInbox.zoneReason.POLICY_PROHIBITED': 'Khu vực cấm tất cả mọi người.',
  'frameInbox.zoneReason.UNAUTHORIZED': 'Không có quyền vào vùng hạn chế tại thời điểm ghi nhận',
  'frameInbox.zoneReason.AUTHORIZED': 'Công nhân có quyền vào khu vực tại thời điểm ghi nhận.',
  'frameInbox.zoneReason.POLICY_NONE': 'Khu vực không áp dụng hạn chế ra/vào.',
};

const en = {
  'frameInbox.scopeCountNote':
    'Counts reflect people with recorded checks in this frame only (flagged cases, not current live person count or total scene headcount).',
  'frameInbox.identityUnconfirmedBadge': 'Identity: Unconfirmed',
  'frameInbox.identityAwaitingSafetyConfirmation': 'Awaiting Safety confirmation',
  'frameInbox.identitySeparateFromZoneAllowed':
    'Zone access and identity are reviewed separately. Name not verified.',
  'frameInbox.subjectFindingsError': 'Could not load findings for this person.',
  'frameInbox.markCaseRead': 'Mark case as read',
  'frameInbox.caseReviewHint': 'Open case to review saved evidence and findings',
  ...ZONE_REASON_EN,
  'episodes.emptyGuideHint':
    'Evidence photos stay closed until you pick a case so personal media is only opened on demand.',
  'episodes.emptyGuideStep1': 'Inspect verified JPEG evidence on demand for the selected subject.',
  'episodes.emptyGuideStep2':
    'Review each PPE or restricted-zone finding independently — marking read never resolves a violation.',
  'trackedWorkspace.title': 'Tracked episode evidence',
  'trackedWorkspace.subtitle':
    'Original observation mappings and verified JPEG media for this tracked episode. Technical segment metadata never implies a Worker or team identity.',
  'trackedWorkspace.loadingDetail': 'Loading tracked episode…',
  'trackedWorkspace.errorDetail': 'Could not load tracked episode metadata. Please try again.',
  'trackedWorkspace.forbiddenDetail':
    'You do not have permission to view this tracked episode in the current scope.',
  'trackedWorkspace.retryDetail': 'Retry episode',
  'trackedWorkspace.stateCollecting': 'Collecting',
  'trackedWorkspace.stateSealed': 'Sealed',
  'trackedWorkspace.revisionBadge': 'Revision #{{revision}}',
  'trackedWorkspace.captureRange': 'Observed window',
  'trackedWorkspace.findingFilterLabel': 'Filter observations by finding',
  'trackedWorkspace.allFindings': 'All findings ({{count}})',
  'trackedWorkspace.findingOption': '{{label}} ({{count}} mappings)',
  'trackedWorkspace.findingReviewsLabel': 'Finding review actions',
  'trackedWorkspace.cameraPpeScope': 'Camera PPE policy',
  'trackedWorkspace.zonePpeScope': 'Zone PPE policy',
  'trackedWorkspace.reviewFindingAction': 'Review finding',
  'trackedWorkspace.createIncidentFromConfirmed':
    'Create incident from confirmed findings ({{count}})',
  'trackedWorkspace.viewLinkedIncidentAction': 'Open linked incident',
  'trackedWorkspace.linkedToIncidentBadge': 'Linked to incident',
  'trackedWorkspace.findingAlertRevision': 'Alert rev #{{revision}}',
  'trackedWorkspace.showEpisodeTechnical': 'Show episode technical metadata',
  'trackedWorkspace.hideEpisodeTechnical': 'Hide episode technical metadata',
  'trackedWorkspace.episodeId': 'Episode ID',
  'trackedWorkspace.siteId': 'Site ID',
  'trackedWorkspace.cameraId': 'Camera ID',
  'trackedWorkspace.segmentId': 'Technical segment ID (not Worker ID)',
  'trackedWorkspace.scopeSha256': 'Scope SHA-256',
  'trackedWorkspace.nextPageFailed': 'Failed to load the next observation page.',
  'unifiedInbox.title': 'Safety alerts',
  'unifiedInbox.statusFilter': 'Review status',
  'unifiedInbox.pendingReview': 'Pending review',
  'unifiedInbox.ungroupedAlert': 'Alert without a frame group',
  'caseReview.title': 'Review findings by person',
  'caseReview.selectPerson': 'Select a person to review',
  'caseReview.pendingOnly': 'Deselect confirmed findings to dismiss pending ones.',
  'caseReview.reminded': 'Safety reminder given on site',
  'caseReview.onsite': 'Resolved on site',
  'caseReview.outcome': 'Outcome',
  'caseReview.ppe': 'Checked protective equipment',
  'caseReview.zone': 'Person left the restricted area',
  'caseReview.other': 'Other',
  'caseReview.note': 'Notes (optional)',
  'caseReview.select': 'Select {{label}}',
  'caseReview.limit': 'Select up to {{count}} alerts per incident',
  'caseReview.dismiss': 'Dismiss',
  'caseReview.choose': 'Choose a decision',
  'caseReview.reason': 'Reason for decision',
  'caseReview.save': 'Save review',
  'caseReview.close': 'Close current case',
  'caseReview.complete': 'Review saved.',
  'caseReview.conflict':
    'These findings changed while you were reviewing. Check the latest statuses before deciding again.',
  'caseReview.error': 'Could not save the review. Try again.',
  'caseReview.missingRevision': 'Review data is incomplete. Open the person’s case for details.',
  'caseReview.tooMany':
    'This case has too many findings to save together. Open the person’s case to review them individually.',
  'caseReview.createIncident': 'Create incident from {{count}} alerts',
  'caseReview.createIncident_one': 'Create incident from {{count}} alert',
  'caseReview.linkedIncident': 'Open linked incident',
  'unifiedInbox.pendingCount': '{{count}} pending review',
  'unifiedInbox.matchingCount': '{{count}} matching violations',
  'unifiedInbox.queueIntro':
    'Review violations grouped by camera frame and individual alerts without a frame group.',
  'unifiedInbox.pickForIncident': 'Select for incident',
  'unifiedInbox.reviewConflict':
    'This alert changed. Check the latest details before submitting again.',
  'unifiedInbox.backToInbox': 'Back to Safety Inbox',
  'unifiedInbox.selectFindingForIncident': 'Include {{label}} in new incident',
  'unifiedInbox.reasonAlreadyLinked': 'Already linked to an incident',
  'unifiedInbox.reasonPendingReview': 'Confirm before creating an incident',
  'unifiedInbox.reasonDismissed': 'Dismissed — excluded',
  'unifiedInbox.reasonClosed': 'Closed — excluded',
  'unifiedInbox.reasonLinkUnavailable': 'Incident link status unavailable',
  'unifiedInbox.reasonInvalidStatus': 'Unavailable for incident creation',
  'unifiedInbox.selectAtLeastOneFinding': 'Select at least one finding.',
  'unifiedInbox.createIncidentFromSelected': 'Create incident from selected findings ({{count}})',
  'unifiedInbox.droppedLinkedSelection_one':
    '{{count}} selected finding was excluded because it is no longer eligible (already linked, dismissed, or closed).',
  'unifiedInbox.droppedLinkedSelection_other':
    '{{count}} selected findings were excluded because they are no longer eligible (already linked, dismissed, or closed).',
};

const vi: Record<keyof typeof en, string> = {
  'frameInbox.scopeCountNote':
    'Số lượng hiển thị chỉ tính các trường hợp cần kiểm tra trong khung hình này (số ca được gắn cờ, không phải số người trực tiếp hiện tại hay tổng quân số tại hiện trường).',
  'frameInbox.identityUnconfirmedBadge': 'Danh tính: Chưa xác nhận',
  'frameInbox.identityAwaitingSafetyConfirmation': 'Chờ Cán bộ an toàn xác nhận',
  'frameInbox.identitySeparateFromZoneAllowed':
    'Quyền vào vùng và danh tính được xét riêng. Chưa xác minh tên.',
  'frameInbox.subjectFindingsError': 'Không tải được phát hiện của người này.',
  'frameInbox.markCaseRead': 'Đánh dấu ca đã đọc',
  'frameInbox.caseReviewHint': 'Mở hồ sơ để xem bằng chứng và phát hiện đã lưu',
  ...ZONE_REASON_VI,
  'episodes.emptyGuideHint':
    'Ảnh bằng chứng không tự mở sẵn — chỉ tải khi bạn chọn một hồ sơ cụ thể bên trái.',
  'episodes.emptyGuideStep1':
    'Mở xem ảnh JPEG gốc có kiểm tra mã băm cho từng lượt ghi nhận của chủ thể.',
  'episodes.emptyGuideStep2':
    'Duyệt riêng từng phát hiện PPE hoặc vùng hạn chế — đánh dấu đã đọc không đồng nghĩa đã xử lý.',
  'trackedWorkspace.title': 'Bằng chứng hồ sơ theo dõi liên tiếp',
  'trackedWorkspace.subtitle':
    'Chuỗi hình ảnh JPEG gốc và các lần ghi nhận của cùng một lượt theo dõi camera. Mã phân đoạn kỹ thuật chỉ phục vụ gom nhóm hình ảnh, không xác định danh tính công nhân hay tổ đội.',
  'trackedWorkspace.loadingDetail': 'Đang tải hồ sơ theo dõi…',
  'trackedWorkspace.errorDetail': 'Không tải được thông tin hồ sơ theo dõi. Vui lòng thử lại.',
  'trackedWorkspace.forbiddenDetail':
    'Bạn không có quyền xem hồ sơ theo dõi này trong phạm vi hiện tại.',
  'trackedWorkspace.retryDetail': 'Thử tải lại hồ sơ',
  'trackedWorkspace.stateCollecting': 'Đang thu thập',
  'trackedWorkspace.stateSealed': 'Đã niêm phong',
  'trackedWorkspace.revisionBadge': 'Phiên bản #{{revision}}',
  'trackedWorkspace.captureRange': 'Khoảng thời gian ghi nhận',
  'trackedWorkspace.findingFilterLabel': 'Lọc quan sát theo phát hiện',
  'trackedWorkspace.allFindings': 'Tất cả phát hiện ({{count}})',
  'trackedWorkspace.findingOption': '{{label}} ({{count}} lần ghi nhận)',
  'trackedWorkspace.findingReviewsLabel': 'Thao tác duyệt từng phát hiện',
  'trackedWorkspace.cameraPpeScope': 'Quy định PPE của camera',
  'trackedWorkspace.zonePpeScope': 'Quy định PPE theo vùng',
  'trackedWorkspace.reviewFindingAction': 'Duyệt phát hiện',
  'trackedWorkspace.createIncidentFromConfirmed':
    'Tạo sự cố từ các phát hiện đã xác nhận ({{count}})',
  'trackedWorkspace.viewLinkedIncidentAction': 'Mở sự cố đã liên kết',
  'trackedWorkspace.linkedToIncidentBadge': 'Đã gắn sự cố',
  'trackedWorkspace.findingAlertRevision': 'Bản cảnh báo #{{revision}}',
  'trackedWorkspace.showEpisodeTechnical': 'Xem mã kỹ thuật của hồ sơ',
  'trackedWorkspace.hideEpisodeTechnical': 'Ẩn mã kỹ thuật của hồ sơ',
  'trackedWorkspace.episodeId': 'Mã hồ sơ',
  'trackedWorkspace.siteId': 'Mã công trường',
  'trackedWorkspace.cameraId': 'Mã camera',
  'trackedWorkspace.segmentId': 'Mã phân đoạn kỹ thuật (không phải mã Công nhân)',
  'trackedWorkspace.scopeSha256': 'SHA-256 phạm vi',
  'trackedWorkspace.nextPageFailed': 'Không tải được trang ghi nhận tiếp theo. Vui lòng thử lại.',
  'unifiedInbox.title': 'Cảnh báo an toàn',
  'unifiedInbox.statusFilter': 'Trạng thái xác minh',
  'unifiedInbox.pendingReview': 'Chờ xác minh',
  'unifiedInbox.ungroupedAlert': 'Cảnh báo chưa có nhóm khung hình',
  'caseReview.title': 'Xác minh phát hiện theo người',
  'caseReview.selectPerson': 'Chọn người cần xác minh',
  'caseReview.pendingOnly': 'Bỏ tích các lỗi đã xác nhận nếu bạn muốn bác bỏ lỗi đang chờ.',
  'caseReview.reminded': 'Đã nhắc nhở tại chỗ',
  'caseReview.onsite': 'Đã xử lý tại chỗ',
  'caseReview.outcome': 'Kết quả xử lý',
  'caseReview.ppe': 'Đã kiểm tra đủ trang bị bảo hộ',
  'caseReview.zone': 'Người đã rời khu vực hạn chế',
  'caseReview.other': 'Khác',
  'caseReview.note': 'Ghi chú (tùy chọn)',
  'caseReview.select': 'Chọn {{label}}',
  'caseReview.limit': 'Chọn tối đa {{count}} cảnh báo cho một sự cố',
  'caseReview.dismiss': 'Bác bỏ',
  'caseReview.choose': 'Chọn quyết định',
  'caseReview.reason': 'Lý do quyết định',
  'caseReview.save': 'Lưu xác minh',
  'caseReview.close': 'Đóng ca đang xem',
  'caseReview.complete': 'Đã lưu xác minh.',
  'caseReview.conflict':
    'Phát hiện đã thay đổi trong lúc bạn xác minh. Hãy kiểm tra trạng thái mới trước khi quyết định lại.',
  'caseReview.error': 'Chưa lưu được xác minh. Vui lòng thử lại.',
  'caseReview.missingRevision': 'Dữ liệu xác minh chưa đầy đủ. Mở hồ sơ người để xem chi tiết.',
  'caseReview.tooMany':
    'Ca này có quá nhiều phát hiện để lưu cùng lúc. Mở hồ sơ người để xác minh từng mục.',
  'caseReview.createIncident': 'Tạo sự cố từ {{count}} cảnh báo',
  'caseReview.createIncident_one': 'Tạo sự cố từ {{count}} cảnh báo',
  'caseReview.linkedIncident': 'Mở sự cố đã liên kết',
  'unifiedInbox.pendingCount': '{{count}} chờ xác minh',
  'unifiedInbox.matchingCount': '{{count}} vi phạm phù hợp',
  'unifiedInbox.queueIntro':
    'Mở khung hình để xem bằng chứng và xác minh vi phạm. Cảnh báo chưa có nhóm khung hình xuất hiện thành dòng riêng.',
  'unifiedInbox.pickForIncident': 'Chọn cho sự cố',
  'unifiedInbox.reviewConflict':
    'Cảnh báo đã thay đổi. Kiểm tra thông tin mới nhất trước khi gửi lại.',
  'unifiedInbox.backToInbox': 'Quay lại hộp thư an toàn',
  'unifiedInbox.selectFindingForIncident': 'Chọn {{label}} để đưa vào sự cố mới',
  'unifiedInbox.reasonAlreadyLinked': 'Đã gắn vào sự cố',
  'unifiedInbox.reasonPendingReview': 'Cần xác nhận trước khi tạo sự cố',
  'unifiedInbox.reasonDismissed': 'Đã bác bỏ — không tạo sự cố',
  'unifiedInbox.reasonClosed': 'Đã đóng — không tạo sự cố',
  'unifiedInbox.reasonLinkUnavailable': 'Chưa rõ trạng thái liên kết sự cố',
  'unifiedInbox.reasonInvalidStatus': 'Không đủ điều kiện tạo sự cố',
  'unifiedInbox.selectAtLeastOneFinding': 'Chọn ít nhất một phát hiện.',
  'unifiedInbox.createIncidentFromSelected': 'Tạo sự cố từ các phát hiện đã chọn ({{count}})',
  'unifiedInbox.droppedLinkedSelection_one':
    'Đã tự loại {{count}} phát hiện vừa chọn vì không còn đủ điều kiện (đã gắn sự cố, bác bỏ hoặc đóng).',
  'unifiedInbox.droppedLinkedSelection_other':
    'Đã tự loại {{count}} phát hiện vừa chọn vì không còn đủ điều kiện (đã gắn sự cố, bác bỏ hoặc đóng).',
};

if (!hasRegisteredFeatureKey('trackedWorkspace.title')) {
  registerFeatureCatalog({ en, vi });
}
