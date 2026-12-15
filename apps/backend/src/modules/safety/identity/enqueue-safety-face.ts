import type { EntityManager } from 'typeorm';
import type { SafetyFacePurpose } from '@smartsite/contracts';

/** Same transaction as the finding; one durable task per continuous case and purpose. */
export async function enqueueSafetyFace(
  manager: EntityManager,
  siteId: string,
  episodeId: string,
  purpose: SafetyFacePurpose,
): Promise<void> {
  await manager.query(
    `INSERT INTO safety_episode_face_job(episode_id,site_id,purpose)
    SELECT id,site_id,$3 FROM safety_episode WHERE id=$1 AND site_id=$2 AND subject_kind='TRACKED'
    ON CONFLICT(episode_id,purpose) DO NOTHING`,
    [episodeId, siteId, purpose],
  );
}
