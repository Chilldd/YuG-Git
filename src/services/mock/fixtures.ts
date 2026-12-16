import type { Change } from "../../contracts/diff";
import type { Commit } from "../../contracts/history";
import type { RepositoryEntry } from "../../contracts/repository";

export const repos: RepositoryEntry[] = [
  {
    id: "yug-tender",
    path: "D:/WorkSpace/YuG/yug-tender",
    pinned: true,
  },
  {
    id: "yug-admin",
    path: "D:/WorkSpace/YuG/yug-admin",
    pinned: true,
  },
  {
    id: "yug-git",
    path: "D:/WorkSpace/YuG/nsh/yug-git",
    pinned: true,
  },
  {
    id: "expert-extract",
    path: "D:/WorkSpace/YuG/expert-extract",
    pinned: true,
  },
  {
    id: "bid-report-svc",
    path: "D:/WorkSpace/YuG/bid-report-svc",
    pinned: false,
  },
  {
    id: "auth-gateway",
    path: "D:/WorkSpace/YuG/auth-gateway",
    pinned: false,
  },
  {
    id: "doc-parser",
    path: "D:/WorkSpace/YuG/doc-parser",
    pinned: false,
  },
  {
    id: "file-storage",
    path: "D:/WorkSpace/YuG/file-storage",
    pinned: false,
  },
  {
    id: "notice-center",
    path: "D:/WorkSpace/YuG/notice-center",
    pinned: false,
  },
  {
    id: "price-engine",
    path: "D:/WorkSpace/YuG/price-engine",
    pinned: false,
  },
  {
    id: "portal-web",
    path: "D:/WorkSpace/YuG/portal-web",
    pinned: false,
  },
  {
    id: "ops-scripts",
    path: "D:/WorkSpace/YuG/ops-scripts",
    pinned: false,
  },
  {
    id: "shared-sdk",
    path: "D:/WorkSpace/YuG/shared-sdk",
    pinned: false,
  },
  {
    id: "legacy-sync",
    path: "D:/WorkSpace/YuG/legacy-sync",
    pinned: false,
  },
];
export const branches = [
  "Tender_2",
  "master",
  "feat/export-pdf",
  "fix/price-calc",
  "feat/bid-audit",
  "release/2.4",
];
export const changes: Change[] = [
  {
    dir: "src/Application/Services",
    name: "TenderSubmissionService.cs",
    status: "M",
    checked: true,
    patch:
      '@@ -38,14 +38,16 @@ public sealed class TenderSubmissionService\n-  public BidResult Submit(long id, SubmitCmd cmd)\n+  public async Task<BidResult> SubmitAsync(long id, SubmitCmd cmd, CancellationToken ct)\n   {\n-      var tender = _repo.GetById(id);\n-      if (tender == null)\n-          throw new InvalidOperationException("标段不存在");\n+      var tender = await _repo.GetByIdAsync(id, ct);\n+      if (tender is null)\n+          return BidResult.NotFound(id);\n \n-      // 校验投标截止时间与保证金状态\n-      var valid = _validator.Validate(tender, cmd);\n-      if (!valid) return BidResult.Failed();\n+      // 校验投标截止时间、保证金与签章状态\n+      var check = await _validator.ValidateAsync(tender, cmd, ct);\n+      if (!check.IsSuccess)\n+          return BidResult.Rejected(check.Reason);\n \n-      tender.MarkSubmitted(_clock.Now);\n-      _repo.Save(tender);\n+      tender.MarkSubmitted(_clock.UtcNow, cmd.UserId);\n+      await _repo.SaveChangesAsync(ct);\n+      await _audit.RecordAsync(tender.Id, "BidSubmitted", ct);\n       return BidResult.Ok(tender.Id);\n   }\n@@ -84,4 +86,5 @@ public sealed class TenderSubmissionService\n   public bool CanWithdraw(Tender tender)\n   {\n-      return tender.Status == Status.Draft;\n+      if (tender.DeadlineUtc <= _clock.UtcNow) return false;\n+      return tender.Status is Status.Draft or Status.Submitted;\n   }\n',
    expandedPatch:
      '@@ -38,14 +38,16 @@ public sealed class TenderSubmissionService\n-  public BidResult Submit(long id, SubmitCmd cmd)\n+  public async Task<BidResult> SubmitAsync(long id, SubmitCmd cmd, CancellationToken ct)\n   {\n-      var tender = _repo.GetById(id);\n-      if (tender == null)\n-          throw new InvalidOperationException("标段不存在");\n+      var tender = await _repo.GetByIdAsync(id, ct);\n+      if (tender is null)\n+          return BidResult.NotFound(id);\n \n-      // 校验投标截止时间与保证金状态\n-      var valid = _validator.Validate(tender, cmd);\n-      if (!valid) return BidResult.Failed();\n+      // 校验投标截止时间、保证金与签章状态\n+      var check = await _validator.ValidateAsync(tender, cmd, ct);\n+      if (!check.IsSuccess)\n+          return BidResult.Rejected(check.Reason);\n \n-      tender.MarkSubmitted(_clock.Now);\n-      _repo.Save(tender);\n+      tender.MarkSubmitted(_clock.UtcNow, cmd.UserId);\n+      await _repo.SaveChangesAsync(ct);\n+      await _audit.RecordAsync(tender.Id, "BidSubmitted", ct);\n       return BidResult.Ok(tender.Id);\n   }\n@@ -80,8 +82,9 @@ public sealed class TenderSubmissionService\n   // 允许在截标前撤回已提交的标书文件\n   public DateTime GetDeadline(Tender tender)\n       => tender.DeadlineUtc;\n \n   public bool CanWithdraw(Tender tender)\n   {\n-      return tender.Status == Status.Draft;\n+      if (tender.DeadlineUtc <= _clock.UtcNow) return false;\n+      return tender.Status is Status.Draft or Status.Submitted;\n   }\n',
  },
  {
    dir: "src/WebApi/Controllers",
    name: "BidController.cs",
    status: "M",
    checked: true,
    patch:
      '@@ -22,6 +22,11 @@ public class BidController : ControllerBase\n   [HttpPost("{id:long}/submit")]\n-  public IActionResult Submit(long id, SubmitCmd cmd)\n+  public async Task<IActionResult> Submit(long id, SubmitCmd cmd, CancellationToken ct)\n   {\n-      var res = _service.Submit(id, cmd);\n-      return Ok(res);\n+      var res = await _service.SubmitAsync(id, cmd, ct);\n+      return res.Code switch\n+      {\n+          ResultCode.NotFound => NotFound(res),\n+          ResultCode.Rejected => UnprocessableEntity(res),\n+          _ => Ok(res)\n+      };\n   }\n',
  },
  {
    dir: "src/Infrastructure/Export",
    name: "BidPdfExporter.cs",
    status: "A",
    checked: true,
    patch:
      '@@ -0,0 +1,11 @@ 新建文件\n+namespace Yug.Tender.Infrastructure.Export;\n+\n+public sealed class BidPdfExporter\n+{\n+  public byte[] ExportSummary(Tender tender)\n+  {\n+      var doc = PdfDocument.Create(tender.Title);\n+      doc.AddSection("投标摘要", tender.Summary);\n+      return doc.ToBytes();\n+  }\n+}\n',
  },
  {
    dir: "src/Application/Services",
    name: "BidValidator.cs",
    status: "M",
    checked: true,
    patch:
      '@@ -14,4 +14,6 @@ public sealed class BidValidator\n-  public bool Validate(Tender t, SubmitCmd cmd)\n+  public async Task<CheckResult> ValidateAsync(Tender t, SubmitCmd cmd, CancellationToken ct)\n   {\n-      return t.DepositPaid && cmd.Files.Count > 0;\n+      if (!t.DepositPaid) return CheckResult.Fail("未缴纳保证金");\n+      if (cmd.Files.Count == 0) return CheckResult.Fail("缺少投标附件");\n+      return await _seal.VerifyAsync(cmd.Signature, ct);\n   }\n',
  },
  {
    dir: "tests/Application.Tests",
    name: "TenderSubmissionTests.cs",
    status: "M",
    checked: false,
    patch:
      "@@ -29,4 +29,6 @@ public class TenderSubmissionTests\n   [Fact]\n-  public void Submit_Should_Succeed()\n+  public async Task SubmitAsync_MissingTender_ReturnsNotFound()\n   {\n+      var res = await _sut.SubmitAsync(999, _cmd, CancellationToken.None);\n+      Assert.Equal(ResultCode.NotFound, res.Code);\n   }\n",
  },
  {
    dir: "src/Application/Obsolete",
    name: "LegacyBidHelper.cs",
    status: "D",
    checked: false,
    patch:
      "@@ -1,3 +0,0 @@ 已删除文件\n-// 旧版同步提交辅助类，已由 TenderSubmissionService 替代\n-public static class LegacyBidHelper\n-{ public static void SubmitSync(long id) { } }\n",
  },
];
export const history: Commit[] = [
  {
    sha: "a7f3c91",
    fullSha: "a7f3c918e2b40c9d1a5f8e6023a19c7b4e1120af",
    subject: "优化评标专家抽取超时重试逻辑",
    author: "林远",
    time: "18 分钟前",
    date: "2026-12-15 17:42",
    lane: 0,
    parents: ["d4e21a8"],
    refs: [],
    current: true,
    files: [
      {
        dir: "src/Application/Services",
        name: "ExpertExtractService.cs",
        status: "M",
        checked: false,
        patch:
          "@@ -62,4 +62,10 @@ public sealed class ExpertExtractService\n-  public async Task<ExtractResult> DrawAsync(long planId)\n+  public async Task<ExtractResult> DrawAsync(long planId, CancellationToken ct)\n   {\n-      return await _gateway.RequestDrawAsync(planId);\n+      for (var attempt = 1; attempt <= 3; attempt++)\n+      {\n+          try { return await _gateway.RequestDrawAsync(planId, ct); }\n+          catch (TimeoutException) when (attempt < 3)\n+          { await Task.Delay(attempt * 500, ct); }\n+      }\n+      return ExtractResult.Timeout(planId);\n   }\n",
      },
      {
        dir: "src/Infrastructure/Options",
        name: "ExtractGatewayOptions.cs",
        status: "M",
        checked: false,
        patch:
          "@@ -8,1 +8,3 @@ public sealed class ExtractGatewayOptions\n-  public int TimeoutSeconds { get; set; } = 10;\n+  public int TimeoutSeconds { get; set; } = 15;\n+  public int MaxRetryCount { get; set; } = 3;\n+  public int RetryBaseDelayMs { get; set; } = 500;\n",
      },
      {
        dir: "src/Infrastructure/Http",
        name: "RetryPolicyHandler.cs",
        status: "A",
        checked: false,
        patch:
          "@@ -0,0 +1,4 @@ 新建重试委托处理器\n+public sealed class RetryPolicyHandler : DelegatingHandler\n+{\n+    private readonly ExtractGatewayOptions _opt;\n+}\n",
      },
      {
        dir: "tests/Application.Tests",
        name: "ExpertExtractTests.cs",
        status: "M",
        checked: false,
        patch:
          "@@ -0,0 +42,2 @@ public class ExpertExtractTests\n+  [Fact]\n+  public async Task DrawAsync_RetriesThreeTimes_OnTimeout()\n",
      },
    ],
  },
  {
    sha: "d4e21a8",
    fullSha: "d4e21a8c3f1907b6e289a0c7f5129d8374a1c902",
    subject: "合并最新 origin/master 到 Tender_2",
    author: "林远",
    time: "2 小时前",
    date: "2026-12-15 15:56",
    lane: 0,
    parents: ["9b60f12", "c81a4e0"],
    refs: [],
    current: true,
    files: [
      {
        dir: "src/WebApi/Middleware",
        name: "AuthTokenMiddleware.cs",
        status: "M",
        checked: false,
        patch:
          '@@ -19,3 +19,4 @@ public sealed class AuthTokenMiddleware\n   var token = ctx.Request.Headers["Authorization"];\n-  if (string.IsNullOrEmpty(token)) return;\n+  if (!TryParseBearer(token, out var jwt))\n+  { ctx.Response.StatusCode = 401; return; }\n   await _next(ctx);\n',
      },
    ],
  },
  {
    sha: "c81a4e0",
    fullSha: "c81a4e092b7e51d4a8c39f2014e78b610c3e9a11",
    subject: "修复统一网关 Token 过期未返回 401 的问题",
    author: "陈默",
    time: "3 小时前",
    date: "2026-12-15 14:40",
    lane: 1,
    parents: ["5e10b77"],
    refs: ["master", "origin/master"],
    current: false,
    files: [
      {
        dir: "src/WebApi/Middleware",
        name: "AuthTokenMiddleware.cs",
        status: "M",
        checked: false,
        patch:
          '@@ -19,2 +19,3 @@ public sealed class AuthTokenMiddleware\n   var token = ctx.Request.Headers["Authorization"];\n-  if (string.IsNullOrEmpty(token)) return;\n+  if (!TryParseBearer(token, out var jwt))\n+  { ctx.Response.StatusCode = 401; return; }\n',
      },
    ],
  },
  {
    sha: "9b60f12",
    fullSha: "9b60f1281c4a9e33d871b206f4e19c5a2d08e319",
    subject: "合并 feat/export-pdf：新增标段汇总 PDF 导出能力",
    author: "林远",
    time: "昨天 19:15",
    date: "2026-12-14 19:15",
    lane: 0,
    parents: ["3c82d44", "7a41e09"],
    refs: [],
    current: true,
    files: [
      {
        dir: "src/Infrastructure/Export",
        name: "PdfTemplateBuilder.cs",
        status: "A",
        checked: false,
        patch:
          "@@ -0,0 +1,5 @@ 新建文件\n+public sealed class PdfTemplateBuilder\n+{\n+  public PdfTemplateBuilder WithHeader(string title)\n+  { _header = title; return this; }\n+}\n",
      },
    ],
  },
  {
    sha: "7a41e09",
    fullSha: "7a41e0914d3c8e72b901f654a2e8c130d97b54a2",
    subject: "实现 PDF 页眉页脚与标段明细表格渲染",
    author: "林远",
    time: "昨天 16:40",
    date: "2026-12-14 16:40",
    lane: 2,
    parents: ["3c82d44"],
    refs: ["feat/export-pdf"],
    current: false,
    files: [
      {
        dir: "src/Infrastructure/Export",
        name: "PdfTemplateBuilder.cs",
        status: "A",
        checked: false,
        patch:
          '@@ -0,0 +1,4 @@ 新建文件\n+public sealed class PdfTemplateBuilder\n+{\n+  private string _header = "";\n+}\n',
      },
    ],
  },
  {
    sha: "3c82d44",
    fullSha: "3c82d4409a7e21b5c8d3f9041e62a875b4c109de",
    subject: "重构投标报价精度舍入规则，统一保留两位小数",
    author: "周明",
    time: "2 天前",
    date: "2026-12-13 18:10",
    lane: 0,
    parents: ["5e10b77"],
    refs: ["fix/price-calc"],
    current: true,
    files: [
      {
        dir: "src/Domain/Pricing",
        name: "PriceCalculator.cs",
        status: "M",
        checked: false,
        patch:
          "@@ -31,2 +31,2 @@ public static class PriceCalculator\n   public static decimal RoundAmount(decimal value)\n-      => Math.Round(value, 2);\n+      => Math.Round(value, 2, MidpointRounding.AwayFromZero);\n",
      },
    ],
  },
  {
    sha: "5e10b77",
    fullSha: "5e10b771b2c9a408d3e6f1927a54c80b3e12d940",
    subject: "初始化 Tender_2 阶段迭代配置与数据库迁移脚本",
    author: "林远",
    time: "4 天前",
    date: "2026-12-11 10:25",
    lane: 1,
    parents: [],
    refs: ["release/2.4"],
    current: true,
    files: [
      {
        dir: "migrations",
        name: "20261211_InitTender2.sql",
        status: "A",
        checked: false,
        patch:
          "@@ -0,0 +1,2 @@ 新建迁移脚本\n+ALTER TABLE tender_submission\n+  ADD COLUMN audit_trace_id VARCHAR(64);\n",
      },
    ],
  },
];
