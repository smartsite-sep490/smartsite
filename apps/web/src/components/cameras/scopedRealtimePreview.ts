import type { CameraMediaImage } from './cameraMediaImage';
import {
  parseCameraPreviewFrame,
  type CameraPreviewDetection,
  type CameraPreviewFrame,
  type CameraPreviewModelObjects,
} from '@smartsite/contracts/camera-preview';
import type { PpeItem } from '@smartsite/contracts/ppe-items';
import type { VideoTestDetection } from './videoTestFixture';
import type { CameraPresentationOverlay } from './matchedCameraPresentation';

export type CameraPreviewModelObjectDetection = CameraPreviewModelObjects['detections'][number];

export { EXPERIMENTAL_OBJECT_CLASSES } from '@smartsite/contracts/camera-preview';
export const POSITIVE_PPE_OBJECT_CLASSES = [
  'Hardhat',
  'Safety Vest',
  'Gloves',
  'Boots',
  'Goggles',
  'Mask',
  'fullbody-Harness',
  'Lanyard-Hook',
] as const;
export const NEGATIVE_PPE_OBJECT_CLASSES = [
  'NO-Hardhat',
  'NO-Safety Vest',
  'NO-Gloves',
  'NO-Boots',
  'NO-Goggles',
  'NO-Mask',
] as const;

/**
 * Supplemental positive PPE object classes shown on primary Focus/Grid object-only overlays.
 * Strictly excludes Person/core classes (0..4) and negative classes (6, 8, 10, 12) so raw
 * boxes never duplicate tracked Person boxes or imply violation/anchorage compliance.
 */
export const SUPPLEMENTAL_POSITIVE_OBJECT_CLASS_IDS = [5, 7, 9, 11, 13, 14] as const;
export const SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES = [
  'Gloves',
  'Boots',
  'Goggles',
  'Mask',
  'fullbody-Harness',
  'Lanyard-Hook',
] as const;

const SUPPLEMENTAL_POSITIVE_CLASS_SET: ReadonlySet<string> = new Set(
  SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES,
);

const SUPPLEMENTAL_POSITIVE_OBJECT_SPECS: Readonly<
  Record<
    number,
    {
      className: (typeof SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES)[number];
      en: string;
      vi: string;
    }
  >
> = {
  5: { className: 'Gloves', en: 'Gloves', vi: 'Găng tay' },
  7: { className: 'Boots', en: 'Boots', vi: 'Giày bảo hộ' },
  9: { className: 'Goggles', en: 'Goggles', vi: 'Kính bảo hộ' },
  11: { className: 'Mask', en: 'Mask', vi: 'Khẩu trang' },
  13: { className: 'fullbody-Harness', en: 'Full-body harness', vi: 'Dây đai toàn thân' },
  14: { className: 'Lanyard-Hook', en: 'Lanyard hook', vi: 'Móc dây an toàn' },
};

export function isSupplementalPositiveModelObject(
  obj: Pick<CameraPreviewModelObjectDetection, 'classId' | 'className'>,
): boolean {
  const spec = SUPPLEMENTAL_POSITIVE_OBJECT_SPECS[obj.classId];
  return Boolean(spec && spec.className === obj.className);
}

export function filterPreliminaryModelObjects(
  modelObjects: CameraPreviewModelObjects,
  showSupplemental: boolean,
  filterClasses?: readonly string[],
  observationMode: 'ppe' | 'zone' = 'ppe',
): CameraPreviewModelObjects {
  if (observationMode === 'zone') {
    return {
      ...modelObjects,
      detections: modelObjects.detections.filter(
        (obj) => obj.classId === 0 && obj.className === 'Person',
      ),
    };
  }
  const core: Readonly<Record<number, string>> = { 0: 'Person', 1: 'Hardhat', 3: 'Safety Vest' };
  return {
    ...modelObjects,
    detections: modelObjects.detections.filter(
      (obj) =>
        core[obj.classId] === obj.className ||
        (showSupplemental &&
          isSupplementalPositiveModelObject(obj) &&
          (!filterClasses?.length || filterClasses.includes(obj.className))),
    ),
  };
}

/**
 * True when filterClasses targets exclusively supplemental positive PPE object classes
 * (IDs 5, 7, 9, 11, 13, 14), distinguishing primary Focus/Grid overlays from legacy debug filters.
 */
export function isSupplementalPositiveFilter(filterClasses?: readonly string[]): boolean {
  return Boolean(
    filterClasses &&
    filterClasses.length > 0 &&
    filterClasses.every((name) => SUPPLEMENTAL_POSITIVE_CLASS_SET.has(name)),
  );
}

export function isCompactMask(
  box: CameraPreviewModelObjectDetection['boundingBox'],
  person: ScopedPreviewDetection['boundingBox'] | undefined,
): boolean {
  if (!person) return false;
  const height = person.y2 - person.y1;
  return (box.y1 + box.y2) / 2 < person.y1 + height * 0.5 && box.y2 - box.y1 <= height * 0.35;
}

/** Keep object-only proposals from contradicting the same frame's tracked status. */
export function filterTrackedObjectConflicts(
  objects: CameraPreviewModelObjects,
  people: readonly ScopedPreviewDetection[],
): CameraPreviewModelObjects {
  return {
    ...objects,
    detections: objects.detections.filter(({ className, boundingBox: box }) => {
      const item =
        className === 'Gloves'
          ? 'GLOVES'
          : className === 'Goggles'
            ? 'GOGGLES'
            : className === 'Boots'
              ? 'BOOTS'
              : null;
      if (!item && className !== 'Mask') return true;
      const x = (box.x1 + box.x2) / 2;
      const y = (box.y1 + box.y2) / 2;
      const owners = people.filter(
        ({ boundingBox: person }) =>
          person && x >= person.x1 && x <= person.x2 && y >= person.y1 && y <= person.y2,
      );
      if (!item) return owners.length === 1 && isCompactMask(box, owners[0]?.boundingBox);
      if (item === 'GOGGLES')
        return owners.length === 1 && owners[0]?.ppeStatus.GOGGLES === 'PRESENT';
      // Unassigned objects remain available in the explicit object-only view.
      // Never suggest that one proposal belongs to two overlapping people.
      return owners.length <= 1 && owners[0]?.ppeStatus[item] !== 'MISSING';
    }),
  };
}

export function filterModelObjectDetections(
  modelObjects: CameraPreviewModelObjects | null | undefined,
  options?: {
    filterClasses?: readonly string[];
    supplementalPositiveOnly?: boolean;
  },
): readonly CameraPreviewModelObjectDetection[] {
  const detections = modelObjects?.detections;
  if (!detections?.length) return [];

  const filterClasses = options?.filterClasses;
  const hasFilter = Boolean(filterClasses && filterClasses.length > 0);
  const supplementalOnly =
    options?.supplementalPositiveOnly ?? isSupplementalPositiveFilter(filterClasses);

  if (supplementalOnly) {
    return detections.filter(
      (obj) =>
        isSupplementalPositiveModelObject(obj) &&
        (!hasFilter || filterClasses!.includes(obj.className)),
    );
  }

  return detections.filter((obj) => {
    const isPositivePpe = (POSITIVE_PPE_OBJECT_CLASSES as readonly string[]).includes(
      obj.className,
    );
    if (hasFilter && isPositivePpe && !filterClasses!.includes(obj.className)) {
      return false;
    }
    return true;
  });
}

export function formatModelObjectLabel(
  obj: Pick<CameraPreviewModelObjectDetection, 'classId' | 'className'>,
  locale: 'en' | 'vi',
  supplementalPositiveOnly = true,
  confirmedMissing = false,
): string {
  if (!supplementalPositiveOnly) {
    if (confirmedMissing && obj.classId === 2 && obj.className === 'NO-Hardhat')
      return locale === 'vi' ? 'Thiếu mũ bảo hộ' : 'Missing hardhat';
    if (obj.classId === 6 && obj.className === 'NO-Gloves')
      return locale === 'vi' ? 'Tay trần' : 'Bare hand';
    if (obj.classId === 10 && obj.className === 'NO-Goggles')
      return locale === 'vi' ? 'Thiếu kính bảo hộ' : 'Missing goggles';
    const core = {
      0: { className: 'Person', en: 'Person', vi: 'Người' },
      1: { className: 'Hardhat', en: 'Hardhat', vi: 'Mũ bảo hộ' },
      3: { className: 'Safety Vest', en: 'Safety Vest', vi: 'Áo phản quang' },
    }[obj.classId];
    if (core?.className === obj.className) return core[locale];
  }
  if (supplementalPositiveOnly) {
    const spec = SUPPLEMENTAL_POSITIVE_OBJECT_SPECS[obj.classId];
    if (spec && spec.className === obj.className) {
      return spec[locale];
    }
  }
  return obj.className;
}

type WearerState = 'PRESENT' | 'MISSING' | 'UNKNOWN';
export type ScopedPreviewDetection = Omit<
  VideoTestDetection,
  'ppeStatus' | 'confirmedMissingItems'
> &
  Pick<CameraPreviewDetection, 'liveFace'> & {
    ppeStatus: Record<'HARD_HAT' | 'SAFETY_VEST', WearerState> &
      Partial<Record<PpeItem, WearerState>>;
    confirmedMissingItems?: readonly PpeItem[];
  };
export type ScopedRealtimePreview = Omit<
  CameraPreviewFrame,
  'type' | 'previewVersion' | 'detections' | 'zoneDetections'
> & {
  detections: ScopedPreviewDetection[];
  zoneDetections: ScopedPreviewDetection[];
};
export interface ScopedDecodedPreview {
  frame: ScopedRealtimePreview;
  image: CameraMediaImage;
}

function toDisplayDetection(
  value: CameraPreviewDetection,
  cameraExternalId: string,
  mode: 'ppe' | 'zone',
): ScopedPreviewDetection {
  return {
    ...value,
    cameraExternalId,
    regionId: value.regionId ?? undefined,
    ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN', ...value.ppeStatus },
    // Ephemeral frame-local display key, never a persisted MF08 alert ID or Worker identity.
    eventId: `REALTIME-${mode}-TRACK-${value.trackId}`,
    timecode: 'LIVE',
  };
}

/** Canonical scoped Backend frame; existing Main WebSocket/replay parser remains unchanged. */
export function parseScopedRealtimePreview(value: unknown): ScopedRealtimePreview {
  const frame = parseCameraPreviewFrame(value);
  return {
    ...frame,
    detections: frame.detections.map((item) =>
      toDisplayDetection(item, frame.cameraExternalId, 'ppe'),
    ),
    zoneDetections: frame.zoneDetections.map((item) =>
      toDisplayDetection(item, frame.cameraExternalId, 'zone'),
    ),
  };
}

/** Pixel-free overlay-metadata v1 projection matching ScopedRealtimePreview display detections. */
export type ScopedOverlayMetadataPreview = Omit<
  CameraPresentationOverlay,
  'type' | 'overlayVersion' | 'sourceKind' | 'detections' | 'zoneDetections'
> & {
  detections: ScopedPreviewDetection[];
  zoneDetections: ScopedPreviewDetection[];
};

export function toScopedOverlayMetadataPreview(
  frame: CameraPresentationOverlay,
): ScopedOverlayMetadataPreview {
  return {
    ...(frame.overlayStage ? { overlayStage: frame.overlayStage } : {}),
    cameraExternalId: frame.cameraExternalId,
    sessionId: frame.sessionId,
    sequenceNumber: frame.sequenceNumber,
    capturedAt: frame.capturedAt,
    width: frame.width,
    height: frame.height,
    ...(frame.zoneAnchor ? { zoneAnchor: frame.zoneAnchor } : {}),
    zonePolygons: frame.zonePolygons,
    detections: frame.detections.map((item) =>
      toDisplayDetection(item, frame.cameraExternalId, 'ppe'),
    ),
    zoneDetections: frame.zoneDetections.map((item) =>
      toDisplayDetection(item, frame.cameraExternalId, 'zone'),
    ),
    ...(frame.modelObjects ? { modelObjects: frame.modelObjects } : {}),
  };
}
