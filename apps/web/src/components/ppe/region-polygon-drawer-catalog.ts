import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import type { RegionReferenceValidationErrorKey } from './cameraRegionReferenceUtils';
import type { RegionPolygonValidationKey } from './region-polygon-geometry';

const REGION_POLYGON_DRAWER_EN = {
  'regionSetup.validation.alreadySaved': 'This polygon draft has already been saved.',
  'regionSetup.error.referenceExpired':
    'Configuration reference image has expired. Your polygon draft is preserved — load and accept a fresh reference image before saving.',
  'regionSetup.error.cancelled': 'Operation cancelled.',
  'regionSetup.error.cameraChangedOrInactive':
    'Camera metadata changed or became inactive. Operation cancelled.',
  'regionSetup.error.wrongScope':
    'Region was created with an unexpected camera or zone scope. Please refresh.',
  'regionSetup.error.403': 'You do not have permission to perform this action.',
  'regionSetup.error.409':
    'Configuration version conflict: camera configuration was updated first. Your polygon draft is preserved — load and accept the latest camera image below, then save again.',
  'regionSetup.error.409Edit':
    'Configuration version conflict: camera configuration was updated first. Your unsaved polygon draft is preserved — load and accept the latest camera image below, or reopen this region from the latest revision.',
  'regionSetup.error.409ReloadBtn': 'Load latest reference (v{version}) & keep draft',
  'regionSetup.error.409ReloadFreshBtn': 'Load fresh reference image & keep draft',
  'regionSetup.error.409AcceptedDraftTitle': 'Reference v{version} active · Edited draft retained',
  'regionSetup.error.409AcceptedReconfirmNotice':
    'Your changes have not been saved yet. Check the outline against this image, then reconfirm the checkbox below to save.',
  'regionSetup.error.readinessConflictReconfirm':
    'Edited draft retained on v{version} — reconfirm the reference-image checkbox above before saving again.',
  'regionSetup.error.referenceInvalid':
    'This camera reference image is no longer valid (expired or camera view changed). Your polygon draft is preserved — load and accept a fresh reference image below, then save again.',
  'regionSetup.error.zonePolicyHistoryUnavailable':
    'Could not save this region because the selected Zone policy history is unavailable on the server. Your polygon draft is preserved. Do not reload the camera image to retry — verify or repair the Zone configuration first, or choose another Zone before saving again.',
  'regionSetup.error.ppePolicyConflict':
    'Could not save this region because the camera PPE policy configuration changed or requires an explicit PPE policy choice. Your polygon draft is preserved — review the PPE policy settings and try saving again.',
  'regionSetup.error.gateCameraUnsupported':
    'Gate cameras cannot have observation regions. Your polygon draft is preserved, but this region cannot be saved to a gate camera.',
  'regionSetup.error.maxActiveRegions':
    'This camera already has the maximum number of active regions (64). Your polygon draft is preserved — deactivate an existing region before saving a new one.',
  'regionSetup.error.409Generic':
    'Could not save this observation region because of a server state conflict. Your polygon draft is preserved — check the Zone and camera configuration before trying again.',
  'regionSetup.error.saveTimeout':
    'Save timed out before server confirmation — this region may already be saved. Your polygon draft is preserved and nothing was retried automatically. Check saved status before saving again to avoid duplicates.',
  'regionSetup.error.saveTimeoutEdit':
    'Save timed out before server confirmation — your geometry update may already be saved. Your polygon draft is preserved and nothing was retried or overwritten automatically. Check saved status before saving again.',
  'regionSetup.error.saveNetworkLost':
    'Connection lost before server confirmation — this region may already be saved. Your polygon draft is preserved and nothing was retried automatically. Reconnect and check saved status before saving again to avoid duplicates.',
  'regionSetup.error.saveNetworkLostEdit':
    'Connection lost before server confirmation — your geometry update may already be saved. Your polygon draft is preserved and nothing was retried or overwritten automatically. Reconnect and check saved status before saving again.',
  'regionSetup.error.timeoutCheckBtn': 'Check saved status',
  'regionSetup.error.timeoutCheckFailed':
    'Could not verify the camera version. Your draft is intact. Check again before saving.',
  'regionSetup.error.timeoutCheckedNote':
    'Camera version checked without overwriting your draft. Review the saved regions, then click Retry save if this region is not saved yet.',
  'regionSetup.error.retrySaveBtn': 'Retry save',
  'regionSetup.error.readinessRetryNow':
    'Saved status checked — your draft is preserved. Click Retry save or Save Region.',
  'regionSetup.error.readinessTimeoutCheck':
    'Save timed out — check saved status above before saving again (draft preserved).',
  'regionSetup.error.readinessNetworkCheck':
    'Connection lost — reconnect and check saved status above before saving again (draft preserved).',
  'regionSetup.error.readinessConflictReload':
    'Load and accept a fresh reference image above to review your preserved draft before saving again.',
  'regionSetup.error.saveDefault':
    'Failed to save observation region. Your polygon draft is preserved — verify your inputs and click Retry save.',
  'regionSetup.error.staleRevisionRecoveryNote':
    'Camera configuration updated to v{camVersion} (reference is v{refVersion}). Load and accept the latest reference image below to keep your draft and retry saving.',
  'regionSetup.error.expiredReferenceRecoveryNote':
    'This reference image has expired. Load and accept a fresh reference image below to keep your draft and retry saving.',
} as const;

const REGION_POLYGON_DRAWER_VI: Record<keyof typeof REGION_POLYGON_DRAWER_EN, string> = {
  'regionSetup.validation.alreadySaved': 'Bản nháp đa giác này đã được lưu trước đó.',
  'regionSetup.error.referenceExpired':
    'Ảnh tham chiếu cấu hình đã hết hạn. Bản nháp đa giác vẫn được giữ nguyên — hãy tải và chấp nhận ảnh tham chiếu mới trước khi lưu.',
  'regionSetup.error.cancelled': 'Đã hủy thao tác.',
  'regionSetup.error.cameraChangedOrInactive':
    'Siêu dữ liệu camera đã thay đổi hoặc camera ngừng hoạt động. Đã hủy thao tác.',
  'regionSetup.error.wrongScope':
    'Vùng quan sát được tạo với phạm vi camera hoặc khu vực không khớp. Vui lòng làm mới.',
  'regionSetup.error.403': 'Bạn không có quyền thực hiện thao tác này.',
  'regionSetup.error.409':
    'Xung đột phiên bản cấu hình: camera vừa được cập nhật lên phiên bản mới. Bản nháp đa giác vẫn được giữ nguyên — hãy tải và chấp nhận ảnh tham chiếu mới nhất bên dưới rồi lưu lại.',
  'regionSetup.error.409Edit':
    'Xung đột phiên bản cấu hình: camera vừa được cập nhật lên phiên bản mới. Bản nháp đa giác vẫn được giữ nguyên — hãy tải và chấp nhận ảnh tham chiếu mới nhất bên dưới, hoặc mở lại vùng từ phiên bản mới nhất.',
  'regionSetup.error.409ReloadBtn': 'Tải ảnh mới nhất (v{version}) & giữ bản nháp',
  'regionSetup.error.409ReloadFreshBtn': 'Tải ảnh tham chiếu mới & giữ bản nháp',
  'regionSetup.error.409AcceptedDraftTitle':
    'Đã chuyển sang ảnh v{version} · Bản nháp đang sửa vẫn được giữ',
  'regionSetup.error.409AcceptedReconfirmNotice':
    'Thay đổi chưa được lưu. Kiểm tra đường viền vùng trên ảnh mới rồi tích ô bên dưới để xác nhận lại trước khi lưu.',
  'regionSetup.error.readinessConflictReconfirm':
    'Đã giữ bản nháp trên ảnh v{version}. Hãy xác nhận lại vị trí vùng để lưu.',
  'regionSetup.error.referenceInvalid':
    'Ảnh tham chiếu camera này không còn hiệu lực (đã hết hạn hoặc khung hình camera vừa thay đổi). Bản nháp đa giác vẫn được giữ nguyên — hãy tải và chấp nhận ảnh tham chiếu mới bên dưới rồi lưu lại.',
  'regionSetup.error.zonePolicyHistoryUnavailable':
    'Không thể lưu vùng quan sát vì lịch sử chính sách của Khu vực (Zone) đang chọn hiện không khả dụng trên máy chủ. Bản nháp đa giác vẫn được giữ nguyên. Không cần tải lại ảnh camera để thử lại — vui lòng kiểm tra/khắc phục cấu hình Khu vực này trước hoặc chọn Khu vực khác rồi lưu lại.',
  'regionSetup.error.ppePolicyConflict':
    'Không thể lưu vùng quan sát vì cấu hình chính sách PPE của camera đã thay đổi hoặc yêu cầu chọn chính sách PPE rõ ràng. Bản nháp đa giác vẫn được giữ nguyên — vui lòng kiểm tra lại phần chính sách PPE rồi lưu lại.',
  'regionSetup.error.gateCameraUnsupported':
    'Camera cổng (Gate) không hỗ trợ tạo vùng quan sát. Bản nháp đa giác vẫn được giữ nguyên nhưng không thể lưu cho camera cổng.',
  'regionSetup.error.maxActiveRegions':
    'Camera này đã đạt số lượng vùng quan sát hoạt động tối đa (64). Bản nháp đa giác vẫn được giữ nguyên — vui lòng tắt bớt một vùng hiện có trước khi lưu vùng mới.',
  'regionSetup.error.409Generic':
    'Không thể lưu vùng quan sát do xung đột trạng thái trên máy chủ. Bản nháp đa giác vẫn được giữ nguyên — vui lòng kiểm tra lại cấu hình Khu vực và camera trước khi thử lại.',
  'regionSetup.error.saveTimeout':
    'Lưu quá thời gian chờ xác nhận từ máy chủ — vùng này có thể đã được lưu. Bản nháp đa giác vẫn được giữ nguyên và hệ thống không tự thử lại. Hãy kiểm tra trạng thái đã lưu trước khi lưu lại để tránh tạo trùng.',
  'regionSetup.error.saveTimeoutEdit':
    'Lưu quá thời gian chờ xác nhận từ máy chủ — cập nhật đa giác có thể đã được lưu. Bản nháp đa giác vẫn được giữ nguyên và hệ thống không tự thử lại hay ghi đè. Hãy kiểm tra trạng thái đã lưu trước khi lưu lại.',
  'regionSetup.error.saveNetworkLost':
    'Mất kết nối mạng trước khi máy chủ xác nhận — vùng này có thể đã được lưu. Bản nháp đa giác vẫn được giữ nguyên và hệ thống không tự thử lại. Hãy kiểm tra lại kết nối và kiểm tra trạng thái đã lưu trước khi lưu lại để tránh tạo trùng.',
  'regionSetup.error.saveNetworkLostEdit':
    'Mất kết nối mạng trước khi máy chủ xác nhận — cập nhật đa giác có thể đã được lưu. Bản nháp đa giác vẫn được giữ nguyên và hệ thống không tự thử lại hay ghi đè. Hãy kiểm tra lại kết nối và kiểm tra trạng thái đã lưu trước khi lưu lại.',
  'regionSetup.error.timeoutCheckBtn': 'Kiểm tra trạng thái đã lưu',
  'regionSetup.error.timeoutCheckFailed':
    'Chưa kiểm tra được phiên bản camera. Bản nháp vẫn còn. Hãy kiểm tra lại trước khi lưu.',
  'regionSetup.error.timeoutCheckedNote':
    'Phiên bản camera chưa đổi. Bản nháp vẫn còn. Hãy xem lại các vùng đã lưu rồi bấm Thử lưu lại nếu vùng này chưa được lưu.',
  'regionSetup.error.retrySaveBtn': 'Thử lưu lại',
  'regionSetup.error.readinessRetryNow':
    'Đã kiểm tra trạng thái lưu — bản vẽ vẫn được giữ nguyên. Bấm Thử lưu lại hoặc Lưu vùng quan sát.',
  'regionSetup.error.readinessTimeoutCheck':
    'Lưu quá thời gian chờ — hãy kiểm tra trạng thái đã lưu phía trên trước khi lưu lại (bản nháp vẫn được giữ nguyên).',
  'regionSetup.error.readinessNetworkCheck':
    'Mất kết nối mạng — hãy kết nối lại và kiểm tra trạng thái đã lưu phía trên trước khi lưu lại (bản nháp vẫn được giữ nguyên).',
  'regionSetup.error.readinessConflictReload':
    'Hãy tải và chấp nhận ảnh tham chiếu mới phía trên để rà soát bản nháp đã giữ trước khi lưu lại.',
  'regionSetup.error.saveDefault':
    'Không thể lưu vùng quan sát. Bản nháp đa giác vẫn được giữ nguyên — hãy kiểm tra lại rồi bấm Thử lưu lại.',
  'regionSetup.error.staleRevisionRecoveryNote':
    'Cấu hình camera đã cập nhật lên v{camVersion} (ảnh tham chiếu đang ở v{refVersion}). Hãy tải và chấp nhận ảnh tham chiếu mới bên dưới để giữ bản vẽ và thử lưu lại.',
  'regionSetup.error.expiredReferenceRecoveryNote':
    'Ảnh tham chiếu này đã hết hạn. Hãy tải và chấp nhận ảnh tham chiếu mới bên dưới để giữ bản vẽ và thử lưu lại.',
};

export type RegionPolygonDrawerCatalogKey = keyof typeof REGION_POLYGON_DRAWER_EN;

export type RegionPolygonDrawerErrorKey =
  RegionReferenceValidationErrorKey | RegionPolygonValidationKey | RegionPolygonDrawerCatalogKey;

export function registerRegionPolygonDrawerCatalog(): void {
  registerFeatureCatalog({
    en: REGION_POLYGON_DRAWER_EN,
    vi: REGION_POLYGON_DRAWER_VI,
  });
}

registerRegionPolygonDrawerCatalog();
