import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  hasRegisteredFeatureKey,
  registerFeatureCatalog,
} from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import type { ScopedPreviewStatus } from '../cameras/useScopedCameraPreview';

export const MONITOR_READABILITY_EN = {
  'monitor.layout.groupAria': 'Camera display layout',
  'monitor.layout.grid4': 'Camera grid',
  'monitor.layout.gridCount': 'Camera grid ({count})',
  'monitor.layout.focus1': 'Focus (1)',
  'monitor.layout.exitFullscreen': 'Exit fullscreen',
  'monitor.layout.useFocusFallback': 'Switch to Focus (1) view',
  'monitor.frameInbox': 'Grouped Frame Inbox',
  'monitor.clearLinkedCamera': 'Show available site cameras',
  'monitor.linkedCameraHint':
    'The requested camera may be disabled in configuration or belong to another site.',
  'monitor.linkedCameraInactiveHint':
    'This camera is disabled in configuration. Open Camera Setup to enable or configure it.',
  'monitor.linkedCameraInactiveOfficerHint':
    'This camera is disabled in configuration. Ask the assigned Site Manager to enable it.',
  'monitor.emptyInactiveHint':
    '{inactive} camera(s) in loaded pages are saved as Disabled in configuration.',
  'monitor.emptyOfficerHint':
    'Camera registration and enabling are managed by the assigned Site Manager.',
  'monitor.openCameraSetup': 'Inspect Camera Setup',
  'monitor.siteErrorDetail': 'Could not load authorized sites. Check network or retry.',
  'monitor.cameraErrorDetail': 'Could not load preview cameras for this site.',
  'monitor.state.cameraUnavailable': 'Camera source unavailable',
  'monitor.state.aiUnavailable': 'AI snapshot unavailable',
  'monitor.state.accessRestricted': 'Camera access restricted',
  'monitor.state.cameraUnavailableHint': 'Camera feed or gateway is currently unreachable.',
  'monitor.state.aiUnavailableHint': 'No current analyzed frame is available from the AI pipeline.',
  'monitor.state.accessRestrictedHint': 'Your current session cannot access this camera stream.',
  'monitor.state.aiPaused': 'AI paused',
  'monitor.state.rawNoAi': 'Raw source only (AI overlay off)',
  'monitor.state.liveSynced': 'Live · AI synced',
  'monitor.state.liveMonitoring': 'Live · AI monitoring',
  'monitor.state.trackingPending': 'Live · Tracking pending',
  'monitor.state.liveApprox': 'Live · AI ~{lagMs}ms',
  'monitor.people.staleZones': 'People count unavailable until zones reload.',
  'monitor.state.refreshZones': 'Live video · refresh zones',
  'monitor.liveHint.refreshZones':
    'Zone settings changed. AI overlays are hidden. Reload zones or refresh the camera list to load the latest settings.',
  'monitor.state.livePendingAi': 'Live video · awaiting AI',
  'monitor.state.liveOverlayPausedLag': 'Live video · AI overlays paused',
  'monitor.state.liveLocalCamera': 'Live local fallback · awaiting AI',
  'monitor.state.liveLocalNoAi': 'Live local fallback (no AI)',
  'monitor.people.paused': 'Person count unavailable',
  'monitor.people.connecting': 'Connecting · Person count pending',
  'monitor.people.unavailable': 'Person count unavailable (no active AI frame)',
  'monitor.people.rawMode': 'Person count unavailable on raw source video',
  'monitor.people.liveLocalSeparateAi':
    'Local camera fallback active · waiting for AI overlays (no AI boxes on native video)',
  'monitor.people.liveLocalNoAi': 'Local camera fallback active (no AI overlays on native video)',
  'monitor.people.latest': 'Latest analysis',
  'monitor.people.analyzing': 'Counting people…',
  'monitor.liveRetry': 'Live video will retry automatically. You can leave this page open.',
  'monitor.people.liveAwaitingAi': 'Live video active · waiting for matching AI overlays',
  'monitor.people.liveOverlayLag': 'Live video active · moving boxes withheld (AI lag {lagMs}ms)',
  'monitor.liveHint.local':
    'Native browser camera fallback only (no AI boxes on native video). Switches automatically to Live AI once matched frames arrive.',
  'monitor.liveHint.connecting':
    'Connecting to live AI stream; no AI overlays until aligned live frames arrive.',
  'monitor.liveHint.waitingFresh':
    'Waiting for a fresh frame from the camera source; no AI overlays until aligned live frames arrive.',
  'monitor.liveHint.unavailable':
    'No fresh live frame is available; no AI overlays until aligned live frames arrive. Retry or check Camera Setup.',
  'monitor.liveHint.preliminary': 'Object boxes are live. People counts update after tracking.',
  'monitor.liveHint.synced': 'Image and AI results use the same captured frame.',
  'monitor.liveHint.monitoring': 'AI overlays appear only on matching frames.',
  'monitor.liveHint.lag':
    'Live video stays smooth; moving boxes resume when AI catches up. Open AI snapshot for the latest analyzed frame.',
  'monitor.liveHint.lagGrid':
    'Live video stays smooth; moving boxes resume when AI catches up. Enlarge camera to open AI snapshot.',
  'monitor.liveHint.pending':
    'Live video active; no AI overlays yet until a matched live frame arrives.',
  'monitor.wall.connectingLive': 'Connecting to live AI stream…',
  'monitor.wall.liveUnavailable': 'Live stream unavailable',
  'monitor.localCanvas.ariaLabel': 'Live local camera video from this browser',
  'monitor.zones.linkedCount': '{count} zone(s)',
  'monitor.tech.summary': 'Technical & source details',
  'monitor.tech.sourceId': 'Source ID:',
  'monitor.tech.configVersion': 'Saved config: v{version}',
  'focus.unavailableAi': 'AI snapshot is currently unavailable (camera feed or AI worker offline).',
  'focus.unavailableSource': 'Camera source video is currently unavailable.',
  'focus.waitingFreshSource':
    'Waiting for a fresh camera image. Retry or check Camera Setup if streaming has not started.',
  'focus.unavailableDenied': 'Access to this camera source is restricted or unavailable.',
  'focus.backToGrid': 'Back to camera grid',
  'monitor.drawer.title': 'Camera observation & evidence',
  'monitor.drawer.subtitle':
    'Preliminary AI observations for this camera. Saved violations and identity decisions are reviewed in Safety Records.',
  'monitor.drawer.closeAria': 'Close evidence inspector',
  'monitor.drawer.closeBtn': 'Close',
  'monitor.drawer.currentStatus': 'Current source state',
  'monitor.drawer.capturedAt': 'Captured at',
  'monitor.drawer.detectionsHeading': 'Person observations in analyzed frame',
  'monitor.drawer.personObservation': 'Person #{index} · Identity not included in this snapshot',
  'monitor.drawer.trackDisclaimer': 'Technical track #{trackId} (not a Worker ID or team)',
  'monitor.drawer.ppeHardHat': 'Hard hat',
  'monitor.drawer.ppeSafetyVest': 'Safety vest',
  'monitor.drawer.ppePresent': 'Detected',
  'monitor.drawer.ppeMissingConfirmed': 'Missing (preliminary)',
  'monitor.drawer.ppeMissingChecking': 'Checking across frames',
  'monitor.drawer.ppeUnobservable': 'Unobservable',
  'monitor.drawer.noDetections': 'No person observations in the current analyzed frame.',
  'monitor.drawer.noActiveFrame':
    'No active analyzed AI frame is available right now. Open saved records below to inspect persisted evidence.',
  'monitor.drawer.openFrameInbox': 'Open Grouped Frame Inbox for this camera',
  'monitor.drawer.openEpisodes': 'Open Safety Records for this camera',
  'monitor.drawer.sessionId': 'Session ID:',
  'monitor.drawer.sequence': 'Frame seq:',
} as const;

export type MonitorReadabilityKey = keyof typeof MONITOR_READABILITY_EN;

export const MONITOR_READABILITY_VI: Record<MonitorReadabilityKey, string> = {
  'monitor.layout.groupAria': 'Bố cục hiển thị camera',
  'monitor.layout.grid4': 'Lưới camera',
  'monitor.layout.gridCount': 'Lưới camera ({count})',
  'monitor.layout.focus1': 'Tiêu điểm (1)',
  'monitor.layout.exitFullscreen': 'Thoát toàn màn hình',
  'monitor.layout.useFocusFallback': 'Chuyển sang khung Tiêu điểm (1)',
  'monitor.frameInbox': 'Hộp thư khung hình gộp',
  'monitor.clearLinkedCamera': 'Xem các camera khả dụng của công trường',
  'monitor.linkedCameraHint':
    'Camera trong liên kết có thể đang tắt trong cấu hình hoặc thuộc công trường khác.',
  'monitor.linkedCameraInactiveHint':
    'Camera này đang tắt trong cấu hình. Mở Thiết lập Camera để bật hoặc cấu hình.',
  'monitor.linkedCameraInactiveOfficerHint':
    'Camera này đang tắt trong cấu hình. Liên hệ Quản lý công trường được phân công để bật camera.',
  'monitor.emptyInactiveHint':
    'Có {inactive} camera trong trang đã tải đang ở trạng thái Đang tắt trong cấu hình.',
  'monitor.emptyOfficerHint':
    'Việc đăng ký và bật camera thuộc quyền của Quản lý công trường được phân công.',
  'monitor.openCameraSetup': 'Xem Thiết lập Camera',
  'monitor.siteErrorDetail': 'Không tải được danh sách công trường được phân quyền. Hãy thử lại.',
  'monitor.cameraErrorDetail': 'Không tải được danh sách camera giám sát của công trường này.',
  'monitor.state.cameraUnavailable': 'Nguồn camera không khả dụng',
  'monitor.state.aiUnavailable': 'Ảnh phân tích AI không khả dụng',
  'monitor.state.accessRestricted': 'Hạn chế quyền truy cập camera',
  'monitor.state.cameraUnavailableHint': 'Hiện không kết nối được nguồn phát hoặc cổng camera.',
  'monitor.state.aiUnavailableHint': 'Chưa có khung hình đã phân tích hiện hành từ tiến trình AI.',
  'monitor.state.accessRestrictedHint':
    'Phiên làm việc hiện tại không có quyền truy cập luồng camera này.',
  'monitor.state.aiPaused': 'Tạm dừng AI',
  'monitor.state.rawNoAi': 'Nguồn gốc trực tiếp (tắt lớp phủ AI)',
  'monitor.state.liveSynced': 'Trực tiếp · Đồng bộ AI',
  'monitor.state.liveMonitoring': 'Trực tiếp · Đang giám sát AI',
  'monitor.state.trackingPending': 'Trực tiếp · Đang chờ AI theo dõi người',
  'monitor.state.liveApprox': 'Trực tiếp · AI trễ ~{lagMs}ms',
  'monitor.people.staleZones': 'Cần tải lại khu vực để xem số người.',
  'monitor.state.refreshZones': 'Video trực tiếp · cần tải lại khu vực',
  'monitor.liveHint.refreshZones':
    'Cấu hình vùng đã thay đổi. Lớp AI đang tạm ẩn. Tải lại khu vực hoặc làm mới danh sách camera để nhận cấu hình mới.',
  'monitor.state.livePendingAi': 'Video trực tiếp · chờ AI',
  'monitor.state.liveOverlayPausedLag': 'Video trực tiếp · tạm ẩn lớp phủ AI',
  'monitor.state.liveLocalCamera': 'Xem trực tiếp từ máy · chờ AI',
  'monitor.state.liveLocalNoAi': 'Xem trực tiếp từ máy (chưa có AI)',
  'monitor.people.paused': 'Số người chưa khả dụng',
  'monitor.people.connecting': 'Đang kết nối · Đang chờ số người',
  'monitor.people.unavailable': 'Số người không khả dụng (chưa có frame AI hiện hành)',
  'monitor.people.rawMode': 'Số người không khả dụng ở chế độ video nguồn gốc',
  'monitor.people.liveLocalSeparateAi':
    'Đang xem dự phòng từ máy này · chờ lớp phủ AI (không vẽ khung AI trên video gốc)',
  'monitor.people.liveLocalNoAi':
    'Đang xem dự phòng từ máy này (không vẽ lớp phủ AI trên video gốc)',
  'monitor.people.latest': 'Lần phân tích gần nhất',
  'monitor.people.analyzing': 'Đang đếm người…',
  'monitor.liveRetry': 'Hệ thống sẽ tự kết nối lại video. Bạn có thể giữ nguyên trang này.',
  'monitor.people.liveAwaitingAi': 'Video đang chạy · chờ lớp phủ AI khớp',
  'monitor.people.liveOverlayLag': 'Video đang chạy · tạm ẩn khung di chuyển (AI trễ {lagMs}ms)',
  'monitor.liveHint.local':
    'Chỉ là luồng dự phòng từ trình duyệt (không vẽ khung AI lên video gốc). Sẽ tự chuyển sang Video trực tiếp kèm AI khi có khung khớp.',
  'monitor.liveHint.connecting':
    'Đang kết nối luồng trực tiếp kèm AI; chưa hiển thị lớp phủ AI cho đến khi nhận được khung khớp.',
  'monitor.liveHint.waitingFresh':
    'Đang chờ khung hình mới từ nguồn camera; chưa hiển thị lớp phủ AI cho đến khi nhận được khung khớp.',
  'monitor.liveHint.unavailable':
    'Chưa có khung hình trực tiếp mới; chưa hiển thị lớp phủ AI cho đến khi nhận được khung khớp. Hãy thử lại hoặc kiểm tra Thiết lập Camera.',
  'monitor.liveHint.preliminary':
    'Khung vật thể đang cập nhật. Số người sẽ cập nhật khi AI theo dõi xong.',
  'monitor.liveHint.synced': 'Hình ảnh và kết quả AI được đồng bộ theo cùng khung hình.',
  'monitor.liveHint.monitoring': 'Lớp phủ AI chỉ hiển thị trên khung hình khớp.',
  'monitor.liveHint.lag':
    'Video vẫn phát mượt; khung di chuyển sẽ hiện lại khi AI bắt kịp. Mở Ảnh phân tích AI để xem khung mới nhất.',
  'monitor.liveHint.lagGrid':
    'Video vẫn phát mượt; khung di chuyển sẽ hiện lại khi AI bắt kịp. Phóng to camera để mở Ảnh phân tích AI.',
  'monitor.liveHint.pending':
    'Video trực tiếp đang chạy; chưa có lớp phủ AI cho đến khi nhận được khung khớp.',
  'monitor.wall.connectingLive': 'Đang kết nối luồng trực tiếp kèm AI…',
  'monitor.wall.liveUnavailable': 'Luồng trực tiếp không khả dụng',
  'monitor.localCanvas.ariaLabel': 'Video trực tiếp từ camera trên trình duyệt này',
  'monitor.zones.linkedCount': '{count} khu vực',
  'monitor.tech.summary': 'Chi tiết kỹ thuật & mã nguồn',
  'monitor.tech.sourceId': 'Mã nguồn:',
  'monitor.tech.configVersion': 'Cấu hình đã lưu: v{version}',
  'focus.unavailableAi':
    'Ảnh phân tích AI hiện không khả dụng (nguồn camera hoặc worker AI đang gián đoạn).',
  'focus.unavailableSource': 'Video nguồn camera hiện không khả dụng.',
  'focus.waitingFreshSource':
    'Đang chờ hình ảnh mới từ camera. Hãy thử lại hoặc kiểm tra Thiết lập Camera nếu nguồn chưa phát.',
  'focus.unavailableDenied': 'Quyền truy cập nguồn camera này bị hạn chế hoặc không khả dụng.',
  'focus.backToGrid': 'Quay lại lưới camera',
  'monitor.drawer.title': 'Quan sát camera & bằng chứng',
  'monitor.drawer.subtitle':
    'Quan sát AI sơ bộ của camera đang chọn. Việc duyệt vi phạm và xác minh danh tính thực hiện tại Hồ sơ an toàn.',
  'monitor.drawer.closeAria': 'Đóng bảng bằng chứng',
  'monitor.drawer.closeBtn': 'Đóng',
  'monitor.drawer.currentStatus': 'Trạng thái nguồn hiện tại',
  'monitor.drawer.capturedAt': 'Thời điểm chụp',
  'monitor.drawer.detectionsHeading': 'Quan sát người trong khung đã phân tích',
  'monitor.drawer.personObservation': 'Người #{index} · Ảnh phân tích này không kèm danh tính',
  'monitor.drawer.trackDisclaimer':
    'Quan sát kỹ thuật #{trackId} (không phải mã công nhân hay tổ đội)',
  'monitor.drawer.ppeHardHat': 'Mũ bảo hộ',
  'monitor.drawer.ppeSafetyVest': 'Áo phản quang',
  'monitor.drawer.ppePresent': 'Đã phát hiện',
  'monitor.drawer.ppeMissingConfirmed': 'Thiếu (quan sát sơ bộ)',
  'monitor.drawer.ppeMissingChecking': 'Đang đối chiếu qua các khung',
  'monitor.drawer.ppeUnobservable': 'Chưa đủ góc nhìn',
  'monitor.drawer.noDetections': 'Không có quan sát người trong khung phân tích hiện tại.',
  'monitor.drawer.noActiveFrame':
    'Hiện chưa có khung phân tích AI đang hoạt động. Mở hồ sơ đã lưu bên dưới để xem bằng chứng.',
  'monitor.drawer.openFrameInbox': 'Mở Hộp thư khung hình gộp của camera này',
  'monitor.drawer.openEpisodes': 'Mở Hồ sơ an toàn của camera này',
  'monitor.drawer.sessionId': 'Mã phiên:',
  'monitor.drawer.sequence': 'Số thứ tự frame:',
};

const SENTINEL_KEY: MonitorReadabilityKey = 'monitor.drawer.openEpisodes';

export function registerMonitorReadabilityCatalog(): void {
  if (hasRegisteredFeatureKey(SENTINEL_KEY)) {
    return;
  }
  registerFeatureCatalog({
    en: MONITOR_READABILITY_EN,
    vi: MONITOR_READABILITY_VI,
  });
}

registerMonitorReadabilityCatalog();

export function useMonitorReadabilityTranslate() {
  registerMonitorReadabilityCatalog();
  const { t: rawT } = useTranslation(SAFETY_NAMESPACE);
  return useCallback(
    (key: MonitorReadabilityKey, params?: Record<string, string | number>) =>
      params ? rawT(key, { replace: params }) : rawT(key),
    [rawT],
  );
}

/** Never render URL userinfo or protocol URLs as technical source identifiers. */
export function isSafeDisplaySourceId(externalId: string | null | undefined): boolean {
  return Boolean(
    externalId &&
    externalId.trim().length > 0 &&
    !externalId.includes('://') &&
    !externalId.includes('@'),
  );
}

export type MonitorSourceFailureKind =
  | 'NONE'
  | 'AI_PAUSED'
  | 'CONNECTING'
  | 'ACCESS_RESTRICTED'
  | 'CAMERA_UNAVAILABLE'
  | 'AI_UNAVAILABLE';

export type MonitorPeopleCountState =
  | { kind: 'ACTIVE_COUNT'; count: number }
  | { kind: 'ZERO_CLEAR_FRAME' }
  | { kind: 'PAUSED' }
  | { kind: 'CONNECTING' }
  | { kind: 'RAW_SOURCE_NO_AI' }
  | { kind: 'UNAVAILABLE' };

export function resolveMonitorTelemetryState(input: {
  isAiPaused: boolean;
  hasActiveAiPreview: boolean;
  detectionsCount: number;
  status: ScopedPreviewStatus;
  errorStatus: number | null;
  isRawTransport?: boolean;
  hasActiveRawMedia?: boolean;
}): {
  failureKind: MonitorSourceFailureKind;
  peopleState: MonitorPeopleCountState;
} {
  if (input.isAiPaused) {
    return {
      failureKind: 'AI_PAUSED',
      peopleState: { kind: 'PAUSED' },
    };
  }

  if (input.isRawTransport) {
    const rawFailureKind: MonitorSourceFailureKind =
      input.hasActiveRawMedia !== false
        ? 'NONE'
        : input.status === 'CONNECTING'
          ? 'CONNECTING'
          : input.errorStatus === 401 || input.errorStatus === 403
            ? 'ACCESS_RESTRICTED'
            : 'CAMERA_UNAVAILABLE';
    return {
      failureKind: rawFailureKind,
      peopleState: { kind: 'RAW_SOURCE_NO_AI' },
    };
  }

  if (input.hasActiveAiPreview) {
    return {
      failureKind: 'NONE',
      peopleState:
        input.detectionsCount > 0
          ? { kind: 'ACTIVE_COUNT', count: input.detectionsCount }
          : { kind: 'ZERO_CLEAR_FRAME' },
    };
  }

  if (input.status === 'CONNECTING') {
    return {
      failureKind: 'CONNECTING',
      peopleState: { kind: 'CONNECTING' },
    };
  }

  if (input.errorStatus === 401 || input.errorStatus === 403) {
    return {
      failureKind: 'ACCESS_RESTRICTED',
      peopleState: { kind: 'UNAVAILABLE' },
    };
  }

  if (
    input.errorStatus === 404 ||
    input.errorStatus === 502 ||
    input.errorStatus === 503 ||
    input.errorStatus === 504
  ) {
    return {
      failureKind: 'CAMERA_UNAVAILABLE',
      peopleState: { kind: 'UNAVAILABLE' },
    };
  }

  return {
    failureKind: 'AI_UNAVAILABLE',
    peopleState: { kind: 'UNAVAILABLE' },
  };
}
