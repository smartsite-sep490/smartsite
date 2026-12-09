import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  AccountResponse,
  ContractorResponse,
  ContractorRepresentativeAssignmentResponse,
} from '@smartsite/api-client';
import { useManagementClient } from '../../../features/auth/auth-session';
import { translate as tr, uiLocale } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/Button';
import { IconPlus, IconSearch } from '../../icons';
import {
  formatParticipationDate,
  getParticipationStatus,
} from '../utils/participation-presentation';

interface Props {
  apiUrl: string;
  token: string;
  userId: string;
  siteId: string;
  contractors: ContractorResponse[];
  representatives: AccountResponse[];
  assignments: ContractorRepresentativeAssignmentResponse[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onCreate: () => void;
  onAssign: (contractorId: string) => void;
  onEdit: (contractor: ContractorResponse) => void;
  onDetails: (contractorId: string) => void;
}

export function SiteContractorDirectory(props: Props) {
  useTranslation();
  const [search, setSearch] = useState('');
  const client = useManagementClient(props.apiUrl);
  const participation = useQuery({
    queryKey: ['site-setup', props.apiUrl, props.userId, 'participations', props.siteId],
    queryFn: () => client.accessSetup(props.token, props.siteId),
  });
  const query = search.trim().toLocaleLowerCase();
  const contractors = props.contractors.filter((contractor) =>
    `${contractor.name} ${contractor.code}`.toLocaleLowerCase().includes(query),
  );
  const statusLabels = {
    ACTIVE: tr('siteOps.statusActive'),
    UPCOMING: tr('siteOps.statusUpcoming'),
    EXPIRED: tr('siteOps.statusExpired'),
  };
  const statusColors = {
    ACTIVE: 'bg-emerald-50 text-emerald-800',
    UPCOMING: 'bg-amber-50 text-amber-800',
    EXPIRED: 'bg-slate-100 text-slate-600',
  };

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white"
      aria-labelledby="contractor-directory-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div>
          <h2 id="contractor-directory-title" className="text-lg font-semibold text-[#041D2E]">
            {tr('common.contractors_on_site')}
          </h2>
          <p className="mt-1 text-sm text-slate-500">{tr('siteSetup.contractorSubtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <input
              type="search"
              aria-label={tr('common.filter_contractors')}
              placeholder={tr('common.filter_contractors')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-10 w-56 max-w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-orange-100"
            />
          </div>
          <Button
            variant="primary"
            leftIcon={<IconPlus className="h-4 w-4" />}
            onClick={props.onCreate}
          >
            {tr('common.create_representative')}
          </Button>
        </div>
        <p className="w-full text-xs text-slate-500">{tr('siteSetup.contractorHint')}</p>
      </div>
      {props.error ? (
        <div
          role="alert"
          className="m-5 mt-0 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {tr('siteSetup.directoryError')}{' '}
          <Button variant="outline" onClick={props.onRetry}>
            {tr('common.retry')}
          </Button>
        </div>
      ) : props.loading ? (
        <p role="status" className="p-8 text-center text-sm text-slate-500">
          {tr('common.loading_contractors_8c3d92')}
        </p>
      ) : props.contractors.length === 0 ? (
        <div className="px-5 py-10 text-center">
          <h3 className="font-semibold text-slate-800">
            {tr('common.no_subcontractors_registered')}
          </h3>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            {tr(
              'site_setup_view.register_a_contractor_for_this_site_before_adding_representatives_or_assigning_wor',
            )}
          </p>
        </div>
      ) : contractors.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-500">
          <p>{tr('siteSetup.noMatchingContractors')}</p>
          <Button variant="ghost" onClick={() => setSearch('')}>
            {tr('common.clear_search')}
          </Button>
        </div>
      ) : (
        <>
          {participation.isError && (
            <div
              role="alert"
              className="mx-5 mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
            >
              {tr('siteSetup.participationError')}
              <Button variant="outline" onClick={() => void participation.refetch()}>
                {tr('common.retry')}
              </Button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] table-fixed text-left text-sm">
              <caption className="sr-only">{tr('common.contractors_on_site')}</caption>
              <thead className="border-y border-slate-200 bg-slate-50 text-xs text-slate-600">
                <tr>
                  <th scope="col" className="w-[23%] px-5 py-3 font-semibold">
                    {tr('common.contractor')}
                  </th>
                  <th scope="col" className="w-[24%] px-4 py-3 font-semibold">
                    {tr('siteSetup.participation')}
                  </th>
                  <th scope="col" className="w-[15%] px-4 py-3 font-semibold">
                    {tr('common.status')}
                  </th>
                  <th scope="col" className="w-[21%] px-4 py-3 font-semibold">
                    {tr('siteSetup.representatives')}
                  </th>
                  <th scope="col" className="w-[17%] px-4 py-3 font-semibold">
                    {tr('common.action')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {contractors.map((contractor) => {
                  const periods =
                    participation.data?.participations.filter(
                      (period) => period.contractorId === contractor.id,
                    ) ?? [];
                  const representativeIds = props.assignments
                    .filter((assignment) => assignment.contractorId === contractor.id)
                    .map((assignment) => assignment.userId);
                  const representatives = props.representatives.filter((rep) =>
                    representativeIds.includes(rep.id),
                  );
                  return (
                    <tr
                      key={contractor.id}
                      className="align-top text-slate-700 hover:bg-slate-50/50"
                    >
                      <th scope="row" className="break-words px-5 py-5 font-medium text-slate-900">
                        {contractor.name}
                        <span className="mt-1 block text-xs font-normal text-slate-500">
                          {contractor.code}
                        </span>
                      </th>
                      <td className="px-4 py-5">
                        {participation.isPending
                          ? tr('common.loading')
                          : participation.isError
                            ? tr('siteSetup.dataUnavailable')
                            : periods.length === 0
                              ? tr('siteSetup.noParticipation')
                              : periods.map((period) => {
                                  const workers = participation.data!.assignments.filter(
                                    (assignment) => assignment.siteContractorId === period.id,
                                  ).length;
                                  const zones = participation.data!.contractorPermissions.filter(
                                    (permission) =>
                                      permission.siteContractorId === period.id &&
                                      !permission.revokedAt,
                                  ).length;
                                  return (
                                    <div key={period.id} className="mb-2 last:mb-0">
                                      <span className="text-xs tabular-nums">
                                        {formatParticipationDate(
                                          period.validFrom,
                                          uiLocale(),
                                          false,
                                        )}{' '}
                                        –{' '}
                                        {period.validUntil
                                          ? formatParticipationDate(
                                              period.validUntil,
                                              uiLocale(),
                                              false,
                                            )
                                          : tr('siteOps.indefinite')}
                                      </span>
                                      <span className="mt-1 block text-xs text-slate-500">
                                        {zones} {tr('siteOps.assignedZones')} · {workers}{' '}
                                        {tr('siteOps.assignedWorkers')}
                                      </span>
                                    </div>
                                  );
                                })}
                      </td>
                      <td className="px-4 py-5">
                        {participation.isPending
                          ? tr('common.loading')
                          : participation.isError || periods.length === 0
                            ? '—'
                            : periods.map((period) => {
                                const status = getParticipationStatus(
                                  period.validFrom,
                                  period.validUntil,
                                );
                                return (
                                  <span
                                    key={period.id}
                                    className={`mb-2 inline-block rounded px-2 py-1 text-xs font-medium ${statusColors[status]}`}
                                  >
                                    {statusLabels[status]}
                                  </span>
                                );
                              })}
                      </td>
                      <td className="break-words px-4 py-5">
                        {representatives.map((rep) => (
                          <div key={rep.id} className="mb-2 last:mb-0">
                            <span className="font-medium text-slate-900">{rep.displayName}</span>
                            <span className="block text-xs text-slate-500">@{rep.username}</span>
                          </div>
                        ))}
                        {representatives.length === 0 && (
                          <span className="text-xs text-slate-500">
                            {representativeIds.length
                              ? tr('siteSetup.dataUnavailable')
                              : tr('siteSetup.noRepresentative')}
                          </span>
                        )}
                        {!representativeIds.length && (
                          <button
                            type="button"
                            onClick={() => props.onAssign(contractor.id)}
                            className="mt-1 block text-xs font-semibold text-[#C6530E] hover:underline focus-visible:outline-2"
                          >
                            {tr('common.assign_existing_rep')}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          <button
                            type="button"
                            onClick={() => props.onDetails(contractor.id)}
                            className="py-1 text-sm font-medium text-[#C6530E] hover:underline focus-visible:outline-2"
                          >
                            {tr('common.view_details_90789c')}
                          </button>
                          <button
                            type="button"
                            onClick={() => props.onEdit(contractor)}
                            className="py-1 text-xs text-slate-600 hover:underline focus-visible:outline-2"
                          >
                            {tr('contractor_profile.edit_contractor')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            {tr('common.contractors_value', { value1: contractors.length })}
          </p>
        </>
      )}
    </section>
  );
}
