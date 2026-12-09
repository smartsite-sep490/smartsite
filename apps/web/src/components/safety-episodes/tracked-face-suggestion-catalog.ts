import {
  parseTrackedEpisodeMediaSource,
  type TrackedEpisodeDetail,
  type TrackedEpisodeMediaSource,
  type TrackedEpisodeOriginalObservation,
} from '@smartsite/contracts/tracked-episode-frames';
import {
  hasRegisteredFeatureKey,
  registerFeatureCatalog,
} from '../../i18n/feature-catalog-registry';

const en = {
  'trackedFaceSuggestion.label': 'Suggested identity',
  'trackedFaceSuggestion.unverifiedShort': 'Unverified',
  'trackedFaceSuggestion.unverifiedDisclaimer':
    'Face match suggestion only; human review is required. Never a confirmed identity or access decision.',
  'trackedFaceSuggestion.humanReviewedShort': 'Manual identity reviewed',
  'trackedFaceSuggestion.humanReviewedNote':
    'Face identity suggestion is hidden because this observation already has a manual identity review record. Open evidence media to view the human record.',
} as const;

const vi: Record<keyof typeof en, string> = {
  'trackedFaceSuggestion.label': 'Gợi ý danh tính',
  'trackedFaceSuggestion.unverifiedShort': 'Chưa xác minh',
  'trackedFaceSuggestion.unverifiedDisclaimer':
    'Chỉ là gợi ý từ nhận diện khuôn mặt, chưa xác minh; cần nhân sự kiểm tra lại và không phải kết luận danh tính hay quyền ra vào.',
  'trackedFaceSuggestion.humanReviewedShort': 'Đã xem xét định danh thủ công',
  'trackedFaceSuggestion.humanReviewedNote':
    'Gợi ý danh tính tạm ẩn vì quan sát này đã có bản ghi định danh thủ công. Mở ảnh bằng chứng để xem bản ghi của nhân sự.',
};

if (!hasRegisteredFeatureKey('trackedFaceSuggestion.label')) {
  registerFeatureCatalog({ en, vi });
}

export function selectFirstTrackedFaceSuggestionSource(
  detail: TrackedEpisodeDetail | null,
  items: readonly TrackedEpisodeOriginalObservation[],
): TrackedEpisodeMediaSource | null {
  if (!detail || items.length === 0) {
    return null;
  }
  const findingAlertIds = new Set(detail.findings.map((finding) => finding.alertId));
  for (const item of items) {
    if (!findingAlertIds.has(item.alertId)) {
      continue;
    }
    const firstFrame = item.frames[0];
    if (!firstFrame) {
      continue;
    }
    const candidate = parseTrackedEpisodeMediaSource({
      alertId: item.alertId,
      eventId: item.eventId,
      personObservationIndex: item.personObservationIndex,
      evidenceIndex: firstFrame.evidenceIndex,
    });
    if (candidate) {
      return candidate;
    }
  }
  return null;
}
