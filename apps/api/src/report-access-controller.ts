import { Controller, Get, Param, Post, Body, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { AccessGuard, type AuthRequest } from "./access";
import { grantOverview, configureWorkflow, setGrant, revokeGrant } from "./report-grants";
import {
  newEdition,
  advanceEdition,
  reviewerPreview,
  reviewerPdf,
  reviewOverview,
  saveDecision,
} from "./report-review";
import { importFund } from "./fund-workflow";
import { deliverPublication, publicList } from "./client-reports";

@Controller("api")
@UseGuards(AccessGuard)
export class ReportAccessController {
  @Get("report-access/:campaign")
  settings(@Req() req: AuthRequest, @Param("campaign") id: string) {
    return grantOverview(req.ctx, id);
  }
  @Post("report-access/:campaign/configure")
  configure(@Req() req: AuthRequest, @Param("campaign") id: string, @Body() data: unknown) {
    return configureWorkflow(req.ctx, id, data);
  }
  @Post("report-access/:campaign/grants")
  grant(@Req() req: AuthRequest, @Param("campaign") id: string, @Body() data: unknown) {
    return setGrant(req.ctx, id, data);
  }
  @Post("report-access/:campaign/grants/:member/revoke")
  revoke(@Req() req: AuthRequest, @Param("campaign") id: string, @Param("member") member: string) {
    return revokeGrant(req.ctx, id, member);
  }
  @Get("report-review/:campaign")
  review(@Req() req: AuthRequest, @Param("campaign") id: string) {
    return reviewOverview(req.ctx, id);
  }
  @Post("report-review/:campaign/fund")
  fund(@Req() req: AuthRequest, @Param("campaign") id: string, @Body() data: unknown) {
    return importFund(req.ctx, id, data);
  }
  @Get("report-review/:campaign/editions/:edition/pdf")
  async internalPdf(
    @Req() req: AuthRequest,
    @Param("campaign") id: string,
    @Param("edition") edition: string,
    @Res() res: Response,
  ) {
    const { bytes, filename } = await reviewerPdf(req.ctx, id, edition);
    res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(filename));
    res.setHeader("Cache-Control", "private, no-store");
    res.type("application/pdf").send(bytes);
  }
  @Post("report-review/:campaign/decisions/:member")
  decision(
    @Req() req: AuthRequest,
    @Param("campaign") id: string,
    @Param("member") member: string,
    @Body() data: unknown,
  ) {
    return saveDecision(req.ctx, id, member, data);
  }
  @Post("report-review/:campaign/editions")
  create(@Req() req: AuthRequest, @Param("campaign") id: string, @Body() data: unknown) {
    return newEdition(req.ctx, id, data);
  }
  @Get("report-review/:campaign/editions/:edition")
  preview(@Req() req: AuthRequest, @Param("campaign") id: string, @Param("edition") edition: string) {
    return reviewerPreview(req.ctx, id, edition);
  }
  @Post("report-review/:campaign/editions/:edition")
  next(
    @Req() req: AuthRequest,
    @Param("campaign") id: string,
    @Param("edition") edition: string,
    @Body() data: unknown,
  ) {
    return advanceEdition(req.ctx, id, edition, data);
  }
  @Get("client-reports")
  list(@Req() req: AuthRequest) {
    return publicList(req.ctx);
  }
  @Get("client-reports/:id")
  async view(@Req() req: AuthRequest, @Param("id") id: string) {
    return (await deliverPublication(req.ctx, id, false)).report;
  }
  @Get("client-reports/:id/pdf")
  async pdf(@Req() req: AuthRequest, @Param("id") id: string, @Res() res: Response) {
    const result = await deliverPublication(req.ctx, id, true);
    res.setHeader(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" + encodeURIComponent(result.report.filename),
    );
    res.type("application/pdf").send(result.bytes);
  }
}
