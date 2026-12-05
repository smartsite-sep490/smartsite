import { Body, Controller, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { acceptsEpisodeFindingIncidents } from '@smartsite/contracts/tracked-episode-frames';
import { invalid } from '../../../common/configuration/commands.js';
import type { AuthenticatedRequest } from '../../auth/auth.service.js';
import { UserAuthGuard } from '../../auth/user-auth.guard.js';
import { SafetyEpisodeQueryService } from './safety-episode-query.service.js';
import { SafetyAlertAccessGuard } from './safety-alert-access.guard.js';
import {
  ReviewSafetyEpisodeCommand,
  SafetyAlertReviewService,
} from './safety-alert-review.service.js';

@ApiTags('safety-episodes')
@ApiBearerAuth('user-token')
@UseGuards(UserAuthGuard)
@Controller('sites/:siteId/safety-episodes')
export class SafetyEpisodesController {
  constructor(
    private readonly episodes: SafetyEpisodeQueryService,
    private readonly reviews: SafetyAlertReviewService,
  ) {}

  @Post(':id/reviews')
  @UseGuards(SafetyAlertAccessGuard)
  @Header('Cache-Control', 'no-store')
  review(
    @Req() request: AuthenticatedRequest,
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Body() input: ReviewSafetyEpisodeCommand,
  ) {
    return this.reviews.reviewEpisode(siteId, id, request.user!.id, input);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @Header('Vary', 'Accept')
  get(
    @Req() request: AuthenticatedRequest,
    @Param('siteId') siteId: string,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (Object.keys(query).length) invalid('Unexpected episode detail query');
    return this.episodes.get(request, siteId, id, {
      includeFindingIncidentId: acceptsEpisodeFindingIncidents(request.headers?.accept),
    });
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthenticatedRequest,
    @Param('siteId') siteId: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.episodes.list(request, siteId, query);
  }
}
