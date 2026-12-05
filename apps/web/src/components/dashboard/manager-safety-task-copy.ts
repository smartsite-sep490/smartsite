import { ApiError } from '@smartsite/api-client';
import { sanitizeSafetyQueryId } from '../safety-episodes/safetyUrlParams';

export type CameraCheckErrorKind = 'unauthorized' | 'forbidden' | 'retriable-error';

export interface ManagerSafetyTaskCopy {
  panelTitle: string;
  panelSubtitle: (siteName: string | undefined) => string;
  cameraHeading: string;
  cameraLoading: string;
  cameraConfiguredBadge: (total: number) => string;
  cameraEmptyBadge: string;
  cameraEmptyPrompt: string;
  cameraConfiguredBody: string;
  cameraAllInactiveNote: string;
  cameraTruthfulnessNote: string;
  cameraEmptyAction: string;
  cameraConfiguredAction: string;
  cameraUnauthorizedBody: string;
  cameraForbiddenBody: string;
  cameraErrorTitle: string;
  cameraRetryAction: string;
}

const COPY_EN: ManagerSafetyTaskCopy = {
  panelTitle: 'Site operational tasks',
  panelSubtitle: (siteName) => `Camera and zone setup for ${siteName ?? 'the selected site'}.`,
  cameraHeading: 'Camera & Zone Setup',
  cameraLoading: 'Checking configured cameras for this site...',
  cameraConfiguredBadge: (total) =>
    total === 1 ? '1 configured camera' : `${total} configured cameras`,
  cameraEmptyBadge: 'Setup needed',
  cameraEmptyPrompt:
    'No cameras are registered for this site yet. Open Camera & Zone Setup to register a camera source, capture a reference image, and configure observation regions and PPE rules.',
  cameraConfiguredBody:
    'Review registered camera sources, reference images, observation regions, and PPE rules for this site.',
  cameraAllInactiveNote:
    'Registered cameras on this site are currently inactive. Open setup to review or enable them.',
  cameraTruthfulnessNote:
    'Shows saved camera setup only; live video and active monitoring are not shown here.',
  cameraEmptyAction: 'Set up site cameras',
  cameraConfiguredAction: 'Open Camera & Zone Setup',
  cameraUnauthorizedBody: 'Session expired while checking site camera configuration.',
  cameraForbiddenBody: 'Access to camera configuration is denied for this site.',
  cameraErrorTitle: 'Could not check camera setup status',
  cameraRetryAction: 'Retry camera setup check',
};

const COPY_VI: ManagerSafetyTaskCopy = {
  panelTitle: 'Tác vụ vận hành công trường',
  panelSubtitle: (siteName) =>
    `Thiết lập camera và khu vực cho ${siteName ?? 'công trường đang chọn'}.`,
  cameraHeading: 'Thiết lập Camera & Khu vực',
  cameraLoading: 'Đang kiểm tra thiết lập camera của công trường...',
  cameraConfiguredBadge: (total) => `${total} camera đã cấu hình`,
  cameraEmptyBadge: 'Cần thiết lập',
  cameraEmptyPrompt:
    'Chưa có camera nào được đăng ký cho công trường này. Mở Thiết lập Camera & Khu vực để đăng ký nguồn camera, chụp ảnh tham chiếu và cấu hình vùng quan sát cùng quy tắc PPE.',
  cameraConfiguredBody:
    'Rà soát nguồn camera đã đăng ký, ảnh tham chiếu, vùng quan sát và quy tắc PPE của công trường này.',
  cameraAllInactiveNote:
    'Các camera đã đăng ký tại công trường này hiện đang tạm ngưng. Mở thiết lập để kiểm tra hoặc bật lại.',
  cameraTruthfulnessNote:
    'Chỉ hiển thị thiết lập camera đã lưu; không phát video trực tiếp hay xác nhận giám sát đang chạy tại đây.',
  cameraEmptyAction: 'Thiết lập camera công trường',
  cameraConfiguredAction: 'Mở Thiết lập Camera & Khu vực',
  cameraUnauthorizedBody: 'Phiên đăng nhập đã hết hạn khi kiểm tra thiết lập camera công trường.',
  cameraForbiddenBody: 'Quyền truy cập thiết lập camera bị từ chối đối với công trường này.',
  cameraErrorTitle: 'Không thể kiểm tra thiết lập camera',
  cameraRetryAction: 'Thử lại kiểm tra camera',
};

export function getManagerSafetyTaskCopy(language?: string | null): ManagerSafetyTaskCopy {
  const normalized = typeof language === 'string' ? language.trim().toLowerCase() : '';
  return normalized.startsWith('vi') ? COPY_VI : COPY_EN;
}

export function buildScopedCameraSetupHref(siteId: string): string | null {
  const safeSiteId = sanitizeSafetyQueryId(siteId);
  if (!safeSiteId) return null;
  const params = new URLSearchParams({
    siteId: safeSiteId,
  });
  return `/camera-setup?${params.toString()}`;
}

export function classifyCameraCheckError(error: unknown): CameraCheckErrorKind {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'unauthorized';
    if (error.status === 403) return 'forbidden';
  }
  return 'retriable-error';
}
