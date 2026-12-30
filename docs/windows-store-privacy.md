# Dayfolio for Windows — privacy information (Store review draft)

Dayfolio is a private illustrated life diary. It is not a medical device,
medical diagnosis or treatment service. The Windows local edition stores
journal entries, health and life observations, original attachments, comics,
goals and review notes on your Windows account. The app does not require a
Dayfolio cloud account for its local mode.

## Data use and control

- Your selected local password authenticates the local journal. The service
  listens on the local loopback interface only. Windows local files are not
  end-to-end encrypted by Dayfolio; use your device's access controls and
  disk encryption.
- No advertising, tracking SDK or unsolicited analytics are intentionally
  included in this local edition. The bundled Next.js runtime telemetry is
  disabled. Microsoft Store, Windows and the browser may have their own
  independent services and privacy settings.
- You may explicitly grant an intelligent assistant access. The helper uses
  Windows current-user DPAPI for the saved connection profile. Review and
  revoke connections from settings. An assistant or other AI provider you
  choose may receive/process data you send to it under its own terms;
  Dayfolio does not automatically send the local diary to an AI provider.
- Export a full ZIP for backup or migration. This backup contains sensitive
  journal data and attachments and is not encrypted by Dayfolio; choose a
  private storage location and protect it. No automatic external backup or
  migration is enabled in the local edition.
- Delete entries using the journal's allowed correction/deletion flows. A
  manually exported ZIP or local recovery copy can retain earlier records
  until you delete that copy yourself. Uninstalling/resetting the Microsoft
  Store edition can remove the app's private LocalState; export a backup to
  a different chosen location before doing so.
- The repository for application code is https://github.com/zhiwehu/dayfolio.
  Do not put health records, original images, passwords or tokens in public
  issue reports.

This text is a review draft for the local Windows app, not for a hosted
installation. The actual Store listing must identify the publisher and
provide their verified privacy contact and a public, stable privacy policy
URL before submission.

# 中文说明

Dayfolio Windows 本地版用于健康与生活手账，不提供医疗诊断、治疗或医疗器械功能。
日志、原始图片、漫画、目标等信息保留在当前 Windows 账号本地。应用不需要
Dayfolio 云账号，只在回环地址运行；建议使用系统账户安全保护和磁盘加密。
本地版未主动加入广告、跟踪或分析功能，Next.js 遥测已关闭；Windows、浏览器和
微软商店由各自服务商独立管理。

智能体只有在您主动连接并确认授权后使用；可在设置中撤销。您主动选择的外部 AI
可能依其自身政策处理您向其提供的信息。Dayfolio 不会自动上传本地日记，也不会
自动创建外部备份。完整备份 ZIP 包含私人信息且不是加密档案，请自行安全保存。
商店版卸载或重置可能清除本地专属数据，请先导出到独立位置。
这是本地商店版隐私说明草稿；正式发布前需由实际发行者补充已确认的联系渠道，
并核实公开隐私政策链接。不要在公共 GitHub issue 中附带私人日记、照片或凭据。
