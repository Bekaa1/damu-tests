import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { AccessGuard, type AuthRequest } from "./access";
import { assignedInterviews, assignInterviews, grantInterviewRetake, interviewDetails, myInterview } from "./interviews";
import {
  abandonInterview,
  acceptVideo,
  adminSessions,
  checkCamera,
  closeCamera,
  finishInterview,
  finishInterviewDraft,
  interviewDraftStatus,
  openCamera,
  openInterviewCamera,
  recordingFile,
  retryVideoConversion,
  uploadInterviewPart,
  watch,
} from "./video";

@Controller("api")
@UseGuards(AccessGuard)
export class VideoController {
  @Get("my/interview") myInterview(@Req() r: AuthRequest, @Query("campaignId") campaignId: string) {
    return myInterview(r.ctx, campaignId);
  }
  @Get("interviews") interviews(
    @Req() r: AuthRequest,
    @Query("campaignId") campaignId: string,
    @Query("membershipId") membershipId?: string,
  ) {
    return assignedInterviews(r.ctx, campaignId, membershipId);
  }
  @Post("interviews/assign") assign(@Req() r: AuthRequest, @Body() body: unknown) {
    return assignInterviews(r.ctx, body);
  }
  @Post("people/:membershipId/interview-retake") retake(
    @Req() r: AuthRequest,
    @Param("membershipId") membershipId: string,
    @Body() body: unknown,
  ) {
    return grantInterviewRetake(r.ctx, membershipId, body);
  }
  @Get("interviews/:id") interview(@Req() r: AuthRequest, @Param("id") id: string) {
    return interviewDetails(r.ctx, id);
  }
  @Post("interviews/:id/camera") interviewCamera(@Req() r: AuthRequest, @Param("id") id: string, @Body() body: unknown) {
    return openInterviewCamera(r.ctx, id, body);
  }
  @Post("video/:id/finish-interview") finishInterview(@Req() r: AuthRequest, @Param("id") id: string) {
    return finishInterview(r.ctx, id);
  }
  @Post("video/:id/interview-buffer/status") draftStatus(
    @Req() r: AuthRequest, @Param("id") id: string, @Body() body: unknown,
  ) {
    return interviewDraftStatus(r.ctx, id, body);
  }
  @Post("video/:id/interview-buffer/chunks") draftChunk(
    @Req() r: AuthRequest, @Param("id") id: string, @Query() query: unknown, @Body() body: unknown,
  ) {
    return uploadInterviewPart(r.ctx, id, query, body);
  }
  @Post("video/:id/interview-buffer/finish") finishDraft(
    @Req() r: AuthRequest, @Param("id") id: string, @Body() body: unknown,
  ) {
    return finishInterviewDraft(r.ctx, id, body);
  }
  @Post("video/:id/abandon-interview") abandonInterview(@Req() r: AuthRequest, @Param("id") id: string) {
    return abandonInterview(r.ctx, id);
  }
  @Post("me/video-consent") consent(
    @Req() r: AuthRequest,
    @Body() body: unknown,
  ) {
    return acceptVideo(r.ctx, body);
  }
  @Post("attempts/:id/camera") open(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return openCamera(r.ctx, id);
  }
  @Post("video/:id/check") check(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return checkCamera(r.ctx, id);
  }
  @Post("video/:id/close") close(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return closeCamera(r.ctx, id);
  }
  @Get("video") list(
    @Req() r: AuthRequest,
    @Query("campaignId") campaignId: string,
  ) {
    return adminSessions(r.ctx, campaignId);
  }
  @Post("video/:id/watch") watch(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return watch(r.ctx, id);
  }
  @Post("video/:id/retry") retry(
    @Req() r: AuthRequest,
    @Param("id") id: string,
  ) {
    return retryVideoConversion(r.ctx, id);
  }
  @Get("video/:id/play") async play(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Res() res: Response,
  ) {
    const file = await recordingFile(r.ctx, id, "play");
    res
      .set("Cache-Control", "private, no-store")
      .type("video/mp4")
      .sendFile(file, { dotfiles: "allow" });
  }
  @Get("video/:id/download") async download(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Res() res: Response,
  ) {
    const file = await recordingFile(r.ctx, id);
    res.set("Cache-Control", "private, no-store");
    res.download(file, "AssessFlow-" + id + ".mp4", { dotfiles: "allow" });
  }
}
