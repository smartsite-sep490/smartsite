import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';

const en = {
  'cameraSetup.appStatus.nextActionsLabel': 'Next actions',
  'cameraSetup.appStatus.reviewRegions': 'Review camera view',
  'cameraSetup.appStatus.openRegions': 'Open observation regions',
  'cameraSetup.appStatus.reviewSource': 'Check camera connection',
  'cameraSetup.appStatus.reviewPpe': 'Review PPE policy',
  'cameraSetup.revisionLabel': 'Saved config version',
  'cameraSetup.savedConfigVersionStatus':
    'Saved config version v{{version}}; worker application status unavailable.',
  'cameraSetup.appStatus.refresh': 'Refresh status',
  'cameraSetup.appStatus.details': 'Technical details',
  'cameraSetup.appStatus.checking': 'Checking whether AI has received the saved configuration…',
  'cameraSetup.appStatus.error': 'Could not confirm whether AI has received the configuration.',
  'cameraSetup.appStatus.forbidden': 'AI application status is unavailable for this scope.',
  'cameraSetup.appStatus.unavailablePrimary': 'Saved · Unable to confirm',
  'cameraSetup.appStatus.savedOnlyVersion': 'Saved version: v{{version}}',
  'cameraSetup.appStatus.revisions': 'Saved version: v{{desired}} · AI reported: {{reported}}',
  'cameraSetup.appStatus.reportedNone': 'none',
  'cameraSetup.appStatus.reportedVersion': 'v{{version}}',
  'cameraSetup.appStatus.state.UNCONFIRMED': 'Saved · Unable to confirm',
  'cameraSetup.appStatus.state.PENDING': 'Saved · Waiting for AI application',
  'cameraSetup.appStatus.state.LOADED': 'AI has received the configuration',
  'cameraSetup.appStatus.state.REJECTED': 'Saved · AI could not apply configuration',
  'cameraSetup.appStatus.state.STALE': 'Saved · Unable to confirm',
  'cameraSetup.appStatus.viewValidity.UNCONFIRMED':
    'Keep the camera fixed; review the region after changing its angle.',
  'cameraSetup.appStatus.viewValidity.NEEDS_REVALIDATION': 'Needs camera angle review',
  'cameraSetup.appStatus.viewValidity.UNAVAILABLE': 'Camera angle reference unavailable',
  'cameraSetup.appStatus.timestamps': 'Observed: {{observedAt}} · Last receipt: {{lastReceiptAt}}',
  'cameraSetup.appStatus.reasonCodeLine': 'Reason code: {{code}}',
  'cameraSetup.appStatus.caveat':
    'Configuration receipt does not prove live video or model accuracy.',
  'cameraSetup.appStatus.reasonLine': 'Reason: {{reason}}',
  'cameraSetup.appStatus.reason.CAMERA_INACTIVE': 'Camera is disabled in configuration.',
  'cameraSetup.appStatus.reason.NO_WORKER_GENERATION':
    'Video source or AI session is temporarily unavailable for this camera.',
  'cameraSetup.appStatus.reason.WORKER_GENERATION_STALE':
    'Previous camera session expired or restarted; AI confirmation has not refreshed yet.',
  'cameraSetup.appStatus.reason.VIEW_UNAVAILABLE': 'Current reference view is unavailable.',
  'cameraSetup.appStatus.reason.CONFIGURATION_NOT_ISSUED':
    'Configuration package is not ready to send to AI yet.',
  'cameraSetup.appStatus.reason.NO_APPLICATION_RECEIPT': 'AI has not confirmed the settings yet.',
  'cameraSetup.appStatus.reason.RECEIPT_CONTEXT_STALE':
    'Previous AI confirmation belongs to an older session or camera angle.',
  'cameraSetup.appStatus.reason.APPLICATION_RECEIPT_STALE':
    'Latest AI confirmation is over 60 seconds old; this does not mean the camera is offline.',
  'cameraSetup.appStatus.reason.DESIRED_CONFIGURATION_PENDING':
    'AI is still using an earlier saved configuration.',
  'cameraSetup.appStatus.reason.OTHER': 'AI reported an application issue.',
  'cameraSetup.appStatus.action.CAMERA_INACTIVE':
    'Next step: enable this camera in configuration before AI can apply it.',
  'cameraSetup.appStatus.action.NO_WORKER_GENERATION':
    'Next step: check or reconnect the video source in Connect camera, then refresh status — keep this saved camera record. Live video availability is separate from applied AI rules.',
  'cameraSetup.appStatus.action.WORKER_GENERATION_STALE':
    'Next step: check the connection in Connect camera and refresh status — keep this saved camera record. Live video recovery is separate from applied AI rules before Zone or PPE settings are confirmed.',
  'cameraSetup.appStatus.action.VIEW_UNAVAILABLE':
    'Next step: if the video source is temporarily unavailable, check the connection in Connect camera first (keep this saved camera record), then load a fresh configuration image in Regions. Live video is separate from applied AI rules.',
  'cameraSetup.appStatus.action.CONFIGURATION_NOT_ISSUED':
    'Next step: configure Monitoring areas or PPE policy independently whenever you want applied AI rules, then refresh status — live video does not require completing Zone or PPE first.',
  'cameraSetup.appStatus.action.NO_APPLICATION_RECEIPT':
    'Next step: wait a moment and click Refresh status to confirm AI has received the settings.',
  'cameraSetup.appStatus.action.RECEIPT_CONTEXT_STALE':
    'Next step: review the camera angle reference image or wait for a fresh AI confirmation.',
  'cameraSetup.appStatus.action.APPLICATION_RECEIPT_STALE':
    'Next step: click Refresh status to check for a newer AI confirmation (live video is checked separately).',
  'cameraSetup.appStatus.action.DESIRED_CONFIGURATION_PENDING':
    'Next step: your saved settings are newer than what AI last confirmed; apply or refresh status shortly.',
  'cameraSetup.appStatus.action.REJECTED_DEFAULT':
    'Next step: review camera source, active region geometry, and PPE policy before saving again.',
  'cameraSetup.appStatus.action.OTHER':
    'Next step: check the camera source and AI device status, then refresh status.',
};

const vi: Record<keyof typeof en, string> = {
  'cameraSetup.appStatus.nextActionsLabel': 'Thao tác tiếp theo',
  'cameraSetup.appStatus.reviewRegions': 'Kiểm tra góc nhìn và vùng',
  'cameraSetup.appStatus.openRegions': 'Mở vùng quan sát',
  'cameraSetup.appStatus.reviewSource': 'Kiểm tra kết nối camera',
  'cameraSetup.appStatus.reviewPpe': 'Kiểm tra chính sách PPE',
  'cameraSetup.revisionLabel': 'Phiên bản cấu hình đã lưu',
  'cameraSetup.savedConfigVersionStatus':
    'Phiên bản cấu hình đã lưu v{{version}}; chưa có trạng thái áp dụng từ máy xử lý camera.',
  'cameraSetup.appStatus.refresh': 'Làm mới trạng thái',
  'cameraSetup.appStatus.details': 'Chi tiết kỹ thuật',
  'cameraSetup.appStatus.checking': 'Đang kiểm tra trạng thái áp dụng cấu hình…',
  'cameraSetup.appStatus.error': 'Chưa xác nhận được cấu hình đã được áp dụng hay chưa.',
  'cameraSetup.appStatus.forbidden':
    'Trạng thái áp dụng cấu hình không khả dụng trong phạm vi này.',
  'cameraSetup.appStatus.unavailablePrimary': 'Đã lưu · Chưa xác nhận được',
  'cameraSetup.appStatus.savedOnlyVersion': 'Phiên bản đã lưu: v{{version}}',
  'cameraSetup.appStatus.revisions':
    'Phiên bản đã lưu: v{{desired}} · Máy xử lý camera báo cáo: {{reported}}',
  'cameraSetup.appStatus.reportedNone': 'chưa có',
  'cameraSetup.appStatus.reportedVersion': 'v{{version}}',
  'cameraSetup.appStatus.state.UNCONFIRMED': 'Đã lưu · Chưa xác nhận được',
  'cameraSetup.appStatus.state.PENDING': 'Đã lưu · Đang chờ áp dụng',
  'cameraSetup.appStatus.state.LOADED': 'Đã nhận cấu hình',
  'cameraSetup.appStatus.state.REJECTED': 'Đã lưu · Không áp dụng được cấu hình',
  'cameraSetup.appStatus.state.STALE': 'Đã lưu · Chưa xác nhận được',
  'cameraSetup.appStatus.viewValidity.UNCONFIRMED':
    'Giữ camera cố định; kiểm tra lại vùng sau khi đổi góc.',
  'cameraSetup.appStatus.viewValidity.NEEDS_REVALIDATION': 'Cần kiểm tra lại góc camera',
  'cameraSetup.appStatus.viewValidity.UNAVAILABLE': 'Chưa có ảnh góc nhìn camera',
  'cameraSetup.appStatus.timestamps':
    'Ghi nhận: {{observedAt}} · Xác nhận gần nhất: {{lastReceiptAt}}',
  'cameraSetup.appStatus.reasonCodeLine': 'Mã lý do: {{code}}',
  'cameraSetup.appStatus.caveat':
    'Xác nhận cấu hình không chứng minh video trực tiếp hay độ chính xác mô hình.',
  'cameraSetup.appStatus.reasonLine': 'Lý do: {{reason}}',
  'cameraSetup.appStatus.reason.CAMERA_INACTIVE': 'Camera đang tắt trong cấu hình.',
  'cameraSetup.appStatus.reason.NO_WORKER_GENERATION':
    'Nguồn hình hoặc phiên xử lý AI của camera này đang tạm thời không khả dụng.',
  'cameraSetup.appStatus.reason.WORKER_GENERATION_STALE':
    'Phiên camera trước đó đã hết hạn hoặc khởi động lại; xác nhận AI chưa được làm mới.',
  'cameraSetup.appStatus.reason.VIEW_UNAVAILABLE': 'Chưa có khung tham chiếu hiện tại.',
  'cameraSetup.appStatus.reason.CONFIGURATION_NOT_ISSUED':
    'Cấu hình chưa sẵn sàng để áp dụng cho camera này.',
  'cameraSetup.appStatus.reason.NO_APPLICATION_RECEIPT':
    'Hệ thống xử lý chưa gửi xác nhận đã nhận cấu hình.',
  'cameraSetup.appStatus.reason.RECEIPT_CONTEXT_STALE':
    'Xác nhận áp dụng trước đó thuộc phiên hoặc góc nhìn cũ.',
  'cameraSetup.appStatus.reason.APPLICATION_RECEIPT_STALE':
    'Xác nhận áp dụng gần nhất đã cũ quá 60 giây; không đồng nghĩa camera mất kết nối.',
  'cameraSetup.appStatus.reason.DESIRED_CONFIGURATION_PENDING':
    'Hệ thống xử lý vẫn đang dùng bản cấu hình đã lưu trước đó.',
  'cameraSetup.appStatus.reason.OTHER': 'Hệ thống xử lý báo lỗi khi áp dụng cấu hình.',
  'cameraSetup.appStatus.action.CAMERA_INACTIVE':
    'Bước tiếp theo: bật camera trong cấu hình trước khi áp dụng.',
  'cameraSetup.appStatus.action.NO_WORKER_GENERATION':
    'Giữ nguyên hồ sơ camera. Kiểm tra kết nối rồi làm mới trạng thái. Bạn có thể xem video trước khi thiết lập AI.',
  'cameraSetup.appStatus.action.WORKER_GENERATION_STALE':
    'Giữ nguyên hồ sơ camera. Làm mới trạng thái để kiểm tra phiên mới. Bạn có thể xem video trước khi thiết lập AI.',
  'cameraSetup.appStatus.action.VIEW_UNAVAILABLE':
    'Nguồn hình tạm thời không khả dụng. Giữ nguyên hồ sơ camera và thử lấy ảnh cấu hình mới. Bạn có thể xem video trước khi thiết lập AI.',
  'cameraSetup.appStatus.action.CONFIGURATION_NOT_ISSUED':
    'Bước tiếp theo: bạn có thể cấu hình riêng Vùng quan sát hoặc Chính sách PPE khi cần áp dụng quy tắc AI, rồi làm mới trạng thái — video trực tiếp không yêu cầu hoàn tất vùng hay PPE trước.',
  'cameraSetup.appStatus.action.NO_APPLICATION_RECEIPT':
    'Bước tiếp theo: chờ một chút rồi nhấn Làm mới trạng thái để kiểm tra xác nhận áp dụng.',
  'cameraSetup.appStatus.action.RECEIPT_CONTEXT_STALE':
    'Bước tiếp theo: kiểm tra lại ảnh góc nhìn tham chiếu hoặc chờ xác nhận mới.',
  'cameraSetup.appStatus.action.APPLICATION_RECEIPT_STALE':
    'Bước tiếp theo: nhấn Làm mới trạng thái để kiểm tra xác nhận mới hơn (video trực tiếp được kiểm tra riêng).',
  'cameraSetup.appStatus.action.DESIRED_CONFIGURATION_PENDING':
    'Bước tiếp theo: cấu hình bạn vừa lưu mới hơn bản xác nhận lần cuối; hãy áp dụng hoặc làm mới trạng thái sau ít giây.',
  'cameraSetup.appStatus.action.REJECTED_DEFAULT':
    'Bước tiếp theo: rà lại nguồn camera, đa giác vùng quan sát và chính sách PPE trước khi lưu lại.',
  'cameraSetup.appStatus.action.OTHER':
    'Bước tiếp theo: kiểm tra nguồn camera và kết nối máy xử lý camera, sau đó làm mới trạng thái.',
};

registerFeatureCatalog({ en, vi });

export type CameraApplicationStatusCopyKey = keyof typeof en;

export const KNOWN_APPLICATION_STATUS_REASON_KEYS: Record<string, CameraApplicationStatusCopyKey> =
  {
    CAMERA_INACTIVE: 'cameraSetup.appStatus.reason.CAMERA_INACTIVE',
    NO_WORKER_GENERATION: 'cameraSetup.appStatus.reason.NO_WORKER_GENERATION',
    WORKER_GENERATION_STALE: 'cameraSetup.appStatus.reason.WORKER_GENERATION_STALE',
    VIEW_UNAVAILABLE: 'cameraSetup.appStatus.reason.VIEW_UNAVAILABLE',
    CONFIGURATION_NOT_ISSUED: 'cameraSetup.appStatus.reason.CONFIGURATION_NOT_ISSUED',
    NO_APPLICATION_RECEIPT: 'cameraSetup.appStatus.reason.NO_APPLICATION_RECEIPT',
    RECEIPT_CONTEXT_STALE: 'cameraSetup.appStatus.reason.RECEIPT_CONTEXT_STALE',
    APPLICATION_RECEIPT_STALE: 'cameraSetup.appStatus.reason.APPLICATION_RECEIPT_STALE',
    DESIRED_CONFIGURATION_PENDING: 'cameraSetup.appStatus.reason.DESIRED_CONFIGURATION_PENDING',
  };

export const KNOWN_APPLICATION_STATUS_ACTION_KEYS: Record<string, CameraApplicationStatusCopyKey> =
  {
    CAMERA_INACTIVE: 'cameraSetup.appStatus.action.CAMERA_INACTIVE',
    NO_WORKER_GENERATION: 'cameraSetup.appStatus.action.NO_WORKER_GENERATION',
    WORKER_GENERATION_STALE: 'cameraSetup.appStatus.action.WORKER_GENERATION_STALE',
    VIEW_UNAVAILABLE: 'cameraSetup.appStatus.action.VIEW_UNAVAILABLE',
    CONFIGURATION_NOT_ISSUED: 'cameraSetup.appStatus.action.CONFIGURATION_NOT_ISSUED',
    NO_APPLICATION_RECEIPT: 'cameraSetup.appStatus.action.NO_APPLICATION_RECEIPT',
    RECEIPT_CONTEXT_STALE: 'cameraSetup.appStatus.action.RECEIPT_CONTEXT_STALE',
    APPLICATION_RECEIPT_STALE: 'cameraSetup.appStatus.action.APPLICATION_RECEIPT_STALE',
    DESIRED_CONFIGURATION_PENDING: 'cameraSetup.appStatus.action.DESIRED_CONFIGURATION_PENDING',
  };
