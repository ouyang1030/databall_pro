export type SiteLocale = 'en' | 'zh-cn' | 'de'

export function resolveLocale(locale: string | undefined): SiteLocale {
  if (locale === 'zh-cn' || locale === 'zh-CN') return 'zh-cn'
  if (locale === 'de') return 'de'
  return 'en'
}

export function localeBasePath(locale: SiteLocale): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  return locale === 'en' ? `${base}/` : `${base}/${locale}/`
}

export function localizedHref(locale: SiteLocale, path: string): string {
  const clean = path.replace(/^\/+/, '')
  return `${localeBasePath(locale)}${clean}`
}

export const EXTERNAL_URLS = {
  repo: 'https://github.com/ouyang1030/DataballPro',
  releases: 'https://github.com/ouyang1030/DataballPro/releases',
  latestRelease: 'https://github.com/ouyang1030/DataballPro/releases/latest',
  issues: 'https://github.com/ouyang1030/DataballPro/issues',
  license: 'https://polyformproject.org/licenses/noncommercial/1.0.0/',
} as const

export interface SiteStrings {
  brandName: string
  metaHomeTitle: string
  metaHomeDescription: string
  nav: {
    features: string
    docs: string
    download: string
    changelog: string
    menuOpen: string
    menuClose: string
    mainNavLabel: string
    languageLabel: string
    themeLabel: string
    switchToLight: string
    switchToDark: string
  }
  breadcrumbs: {
    docsRoot: string
    ariaLabel: string
  }
  hero: {
    headline: string
    subheadline: string
    primaryCta: string
    secondaryCta: string
    tabs: {
      workspace: string
      pitch: string
      analytics: string
    }
    pitchToggle: {
      voronoi: string
      convexHull: string
      pause: string
      play: string
    }
    analyticsToggle: {
      events: string
      passes: string
      physical: string
      areas: string
    }
    alts: {
      workspace: string
      voronoi: string
      convexHull: string
      events: string
      passes: string
      physical: string
      areas: string
    }
  }
  workflow: {
    heading: string
    steps: Array<{
      num: string
      title: string
      summary: string
      href: string
    }>
  }
  capabilities: {
    heading: string
    browseAll: string
    spotlights: [
      {
        title: string
        description: string
        cta: string
        href: string
        imageAlt: string
        syncAlt: string
      },
      {
        title: string
        description: string
        cta: string
        href: string
        imageAlt: string
        detailsAlt: string
      },
    ]
    modules: Array<{
      icon: 'video' | 'telestration' | 'analytics' | 'export'
      title: string
      description: string
      cta: string
      href: string
    }>
  }
  getStarted: {
    heading: string
    licenseNote: string
    allInstallers: string
    platforms: Array<{
      os: string
      detail: string
      cta: string
    }>
    quickLinks: Array<{ label: string; href: string }>
  }
  downloadPage: {
    latestReleaseCta: string
    changelogCta: string
    platformsHeading: string
    platforms: Array<{
      os: string
      files: string[]
      steps: string[]
      updateHint: string
    }>
    compatibilityHeading: string
    compatibilityRows: Array<{ area: string; support: string }>
    licenseHeading: string
    licenseBody: string
    licenseLinkLabel: string
    nextStepHeading: string
    nextStepBody: string
    nextStepCta: string
  }
  footer: {
    license: string
    columns: Array<{
      title: string
      links: Array<{ label: string; href: string; external?: boolean }>
    }>
  }
}

export const SITE_STRINGS: Record<SiteLocale, SiteStrings> = {
  en: {
    brandName: 'DataballPro',
    metaHomeTitle: 'DataballPro — Football Video & Performance Analysis',
    metaHomeDescription:
      'Desktop software for football video annotation, synchronized 2D tracking data, player-following telestration, and performance analysis.',
    nav: {
      features: 'Features',
      docs: 'Docs',
      download: 'Download',
      changelog: 'Changelog',
      menuOpen: 'Open navigation menu',
      menuClose: 'Close navigation menu',
      mainNavLabel: 'Main navigation',
      languageLabel: 'Language',
      themeLabel: 'Appearance',
      switchToLight: 'Switch to light theme',
      switchToDark: 'Switch to dark theme',
    },
    breadcrumbs: {
      docsRoot: 'Docs',
      ariaLabel: 'Breadcrumb',
    },
    hero: {
      headline: 'From match video to structured tactical insight.',
      subheadline:
        'Annotate events, synchronize 2D tracking data, draw on clips, and analyze the match in one local desktop workspace.',
      primaryCta: 'Download DataballPro',
      secondaryCta: 'Documentation',
      tabs: {
        workspace: 'Workspace',
        pitch: '2D Pitch',
        analytics: 'Analytics',
      },
      pitchToggle: {
        voronoi: 'Voronoi',
        convexHull: 'Convex Hull',
        pause: 'Pause',
        play: 'Play',
      },
      analyticsToggle: {
        events: 'Events',
        passes: 'Passes',
        physical: 'Physical',
        areas: 'Areas',
      },
      alts: {
        workspace:
          'DataballPro desktop workspace showing match video alongside the synchronized 2D pitch and multi-track annotation timeline',
        voronoi:
          'Animated 2D football pitch displaying Voronoi space-control cells updating with player movement',
        convexHull:
          'Animated 2D football pitch showing home and away team convex hulls with area, length, and width measurements',
        events:
          'Event Explorer showing pitch-wide passes, shots, dribbles, and tackles alongside the clickable event list and clip player',
        passes:
          'Event Explorer Passes view plotting directional pass routes with completion statistics and clip preview',
        physical:
          'Physical Metrics table showing total distance, speed zones, and maximum and average speed by player',
        areas:
          'Player Heatmap Areas view showing right-wing occupancy share and spatial intensity across the pitch',
      },
    },
    workflow: {
      heading: 'One seamless workflow',
      steps: [
        {
          num: '01',
          title: 'Import',
          summary:
            'Open match video or live streams with optional tracking data.',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: 'Annotate',
          summary: 'Code phases and events with custom buttons and shortcuts.',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: 'Visualize',
          summary:
            'Inspect 2D pitch overlays and player-following telestration.',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: 'Analyze',
          summary: 'Compare passes, transitions, speed zones, heatmaps, and κ.',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: 'Export',
          summary:
            'Export CSV, JSON, fused tracking frames, or merged MP4 clips.',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: 'Built for football analysis.',
      browseAll: 'All docs',
      spotlights: [
        {
          title: 'Synchronized 2D tracking pitch',
          description:
            'Align TRACAB, Opta, TGV, FIFA EFI, or CSV data with offset and drift controls, then inspect Voronoi, Convex Hull, formation, and marking overlays.',
          cta: 'Pitch & tracking docs',
          href: 'tracking/pitch-panel/',
          imageAlt:
            'DataballPro 2D Pitch Panel in Grass mode showing numbered home and away players and the yellow ball',
          syncAlt:
            'Synchronization bar with data time readout, offset adjustment, drift rate, and crosshair alignment controls',
        },
        {
          title: 'Multi-track timeline & Code Window',
          description:
            'Tag with custom or FIFA templates, snap clip edges to the playhead, inspect overlaps, and replay any Matrix count directly.',
          cta: 'Timeline & coding docs',
          href: 'annotation/timeline/',
          imageAlt:
            'DataballPro Code Window in Edit mode with categorized phase buttons, qualifiers, team controls, and button properties',
          detailsAlt:
            'Multi-track annotation timeline with colored category clips, playhead indicator, and active clip selection',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: 'Video & Live Capture',
          description:
            'Frame-by-frame stepping, 0.25x–2x playback, trimming, and live recording from streams or capture devices.',
          cta: 'Playback',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: 'Telestration',
          description:
            '17 tactical effects, automatic pitch calibration, player-following tags, freeze frames, and burn-in MP4 export.',
          cta: 'Effects',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: 'Performance Analysis',
          description:
            'Pass maps, transition Sankey charts, speed zones over the match, most demanding passages, heatmaps, and Cohen’s or Fleiss’ κ reliability.',
          cta: 'Analysis',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: 'Export & Sharing',
          description:
            'Export filtered annotations, frame-by-frame tables, fused tracking CSV/JSON, or compiled MP4 playlists.',
          cta: 'Export',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: 'Start analyzing your first match',
      licenseNote:
        'Free for research and teaching under PolyForm Noncommercial 1.0.0.',
      allInstallers: 'Installation guide',
      platforms: [
        {
          os: 'macOS',
          detail: 'Apple silicon (.dmg)',
          cta: 'Download .dmg',
        },
        {
          os: 'Windows',
          detail: 'x64 setup (.exe / .msi)',
          cta: 'Download installer',
        },
        {
          os: 'Linux',
          detail: 'Portable (.AppImage)',
          cta: 'Download .AppImage',
        },
      ],
      quickLinks: [
        { label: 'Getting Started', href: 'fundamentals/getting-started/' },
        { label: 'The Workspace', href: 'fundamentals/workspace/' },
        { label: 'Keyboard Shortcuts', href: 'reference/keyboard-shortcuts/' },
        { label: 'CSV Format', href: 'reference/csv-format/' },
      ],
    },
    downloadPage: {
      latestReleaseCta: 'Download Latest Release',
      changelogCta: 'Release Notes',
      platformsHeading: 'Platforms',
      platforms: [
        {
          os: 'macOS 13+ (Apple silicon)',
          files: ['.dmg'],
          steps: [
            'Download the `.dmg` disk image from the latest GitHub release.',
            'Open it and drag DataballPro into Applications.',
            'If macOS says that the app is damaged, run `xattr -cr /Applications/DataballPro.app` in Terminal and open it again. The app is not signed yet.',
            'Adjust language and theme anytime under DataballPro → Settings (`Cmd + ,`).',
          ],
          updateHint: 'Updates: DataballPro → Check for Updates…',
        },
        {
          os: 'Windows (x64)',
          files: ['x64-setup.exe', '.msi'],
          steps: [
            'Download `x64-setup.exe` for desktop installs, or `.msi` for managed devices.',
            'Run the installer and follow the prompts. If Windows shows a SmartScreen warning, click More info, then Run anyway. The installer is not signed yet.',
            'Keep project names and folder paths short using ASCII letters, digits, `_`, and `-`.',
          ],
          updateHint: 'Updates: Menu → Check for Updates…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            'Download the `.AppImage` file from the latest GitHub release. It needs glibc 2.38 or later, such as in Ubuntu 24.04.',
            'Make it executable (`chmod +x DataballPro*.AppImage`).',
            'Launch directly with no system-wide installation required.',
          ],
          updateHint: 'Updates: replace with the latest AppImage release.',
        },
      ],
      compatibilityHeading: 'Supported formats',
      compatibilityRows: [
        {
          area: 'Video',
          support:
            'MP4, MOV, AVI, MKV, WebM, M4V (automatic proxy for >1080p or HDR clips in Telestration)',
        },
        {
          area: 'Live Capture',
          support:
            'Web Player, RTSP / RTMP / HLS streams, cameras & capture cards (yt-dlp optional for YouTube)',
        },
        {
          area: 'Tracking Data',
          support:
            'TRACAB + Opta F24/F7 (25 fps), TGV + Match XML (10/25 fps), FIFA EFI (50 fps), CSV (any fps)',
        },
        {
          area: 'Exports',
          support:
            'Annotation List, Frame-by-Frame, Event Data, Fused Tracking (CSV / JSON), MP4 clips & burn-in video',
        },
      ],
      licenseHeading: 'License',
      licenseBody:
        'Distributed under PolyForm Noncommercial 1.0.0: free for academic research, teaching, and other noncommercial use. Commercial use requires a separate license.',
      licenseLinkLabel: 'PolyForm Noncommercial 1.0.0',
      nextStepHeading: 'Create your first project',
      nextStepBody:
        'Open a match video, configure your Code Window layout, or start a live recording.',
      nextStepCta: 'Getting Started',
    },
    footer: {
      license: 'PolyForm Noncommercial 1.0.0',
      columns: [
        {
          title: 'Product',
          links: [
            { label: 'Overview', href: '' },
            { label: 'Capabilities', href: '#capabilities' },
            { label: 'Download', href: 'download/' },
            {
              label: 'Changelog',
              href: EXTERNAL_URLS.releases,
              external: true,
            },
          ],
        },
        {
          title: 'Documentation',
          links: [
            { label: 'Getting Started', href: 'fundamentals/getting-started/' },
            { label: 'Code Window', href: 'annotation/code-window/' },
            { label: 'Telestration', href: 'telestration/effects/' },
            { label: '2D Pitch', href: 'tracking/pitch-panel/' },
            { label: 'Analysis Tools', href: 'analysis/tools/' },
          ],
        },
        {
          title: 'Reference',
          links: [
            {
              label: 'Keyboard Shortcuts',
              href: 'reference/keyboard-shortcuts/',
            },
            { label: 'CSV Format', href: 'reference/csv-format/' },
            { label: 'Preferences', href: 'reference/preferences/' },
            { label: 'Exporting Data', href: 'sharing/export/' },
          ],
        },
        {
          title: 'Project',
          links: [
            { label: 'GitHub', href: EXTERNAL_URLS.repo, external: true },
            {
              label: 'Report Issue',
              href: EXTERNAL_URLS.issues,
              external: true,
            },
            { label: 'License', href: EXTERNAL_URLS.license, external: true },
          ],
        },
      ],
    },
  },

  'zh-cn': {
    brandName: 'DataballPro',
    metaHomeTitle: 'DataballPro — 足球视频与运动表现分析',
    metaHomeDescription:
      '面向足球分析师与科研人员的桌面软件：事件标注、2D 追踪数据同步、球员跟随战术绘图与运动表现分析。',
    nav: {
      features: '功能',
      docs: '文档',
      download: '下载',
      changelog: '更新日志',
      menuOpen: '打开导航菜单',
      menuClose: '关闭导航菜单',
      mainNavLabel: '主导航',
      languageLabel: '语言',
      themeLabel: '外观',
      switchToLight: '切换为浅色主题',
      switchToDark: '切换为深色主题',
    },
    breadcrumbs: {
      docsRoot: '文档',
      ariaLabel: '页面路径',
    },
    hero: {
      headline: '从比赛视频，到可验证的战术洞察。',
      subheadline:
        '在本地桌面工作区中完成事件标注、2D 追踪同步、战术绘图与比赛分析。',
      primaryCta: '下载 DataballPro',
      secondaryCta: '使用文档',
      tabs: {
        workspace: '工作区',
        pitch: '2D 球场',
        analytics: '数据分析',
      },
      pitchToggle: {
        voronoi: 'Voronoi',
        convexHull: '球队凸包',
        pause: '暂停',
        play: '播放',
      },
      analyticsToggle: {
        events: '事件',
        passes: '传球',
        physical: '体能',
        areas: '区域',
      },
      alts: {
        workspace:
          'DataballPro 桌面端工作区界面，并排展示比赛视频、同步的 2D 球场面板与下方多轨道标注时间线',
        voronoi:
          '2D 足球场动态演示，展示随球员移动实时更新的 Voronoi 空间控制区域',
        convexHull:
          '2D 足球场动态演示，展示主客队凸包覆盖面积、阵型长度与宽度指标',
        events:
          '事件探索界面，展示全场传球、射门、盘带和抢断分布，右侧附带事件列表与片段预览',
        passes:
          '事件探索传球视图，展示球场传球路线箭头、成功率统计表与视频片段预览',
        physical:
          '体能指标表格，按球员列出总跑动距离、各速度区间距离以及最高与平均速度',
        areas: '球员热力图区域视图，展示右路通道停留时间占比与球场空间热区分布',
      },
    },
    workflow: {
      heading: '一套连贯的分析流程',
      steps: [
        {
          num: '01',
          title: '导入',
          summary: '打开比赛视频或实时流，按需载入追踪数据。',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: '标注',
          summary: '用自定义按钮与快捷键完成比赛事件编码。',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: '可视化',
          summary: '查看 2D 球场叠加层并绘制跟随球员的战术图形。',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: '分析',
          summary: '统计传球、阶段转换、跑动区间、热图与信度 κ。',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: '导出',
          summary: '输出 CSV、JSON、融合追踪帧或合并 MP4 片段。',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: '专为足球分析打造。',
      browseAll: '全部文档',
      spotlights: [
        {
          title: '视频同步的 2D 追踪球场',
          description:
            '通过偏移与漂移校准对齐 TRACAB、Opta、TGV、FIFA EFI 或 CSV 数据，叠加 Voronoi、凸包、阵型与盯人视图。',
          cta: '追踪与球场文档',
          href: 'tracking/pitch-panel/',
          imageAlt:
            'DataballPro 2D 球场草坪视图，显示带球衣号码的红蓝双方球员及黄色足球位置',
          syncAlt:
            '球场底部同步控件，包含数据时间、偏移量调节、漂移系数与准星对齐按钮',
        },
        {
          title: '多轨道时间线与 Code Window',
          description:
            '支持自定义与 FIFA 模板、播放头吸附剪辑、重叠检测，以及从矩阵一键连续回放片段。',
          cta: '标注与时间线文档',
          href: 'annotation/timeline/',
          imageAlt:
            'DataballPro 编辑模式下的 Code Window，展示分类阶段按钮、附加标签、球队按钮与属性面板',
          detailsAlt:
            '多轨道标注时间线视图，展示按类别分行的彩色片段、红色播放头与白色高亮选中项',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: '视频与实时录制',
          description:
            '逐帧步进、0.25x–2x 变速、片段裁切，支持直播流与采集卡边录边标。',
          cta: '视频播放',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: '战术标注',
          description:
            '17 种战术图形、自动球场校准、球员跟随名牌、定格画面与烧录导出。',
          cta: '效果库',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: '运动表现分析',
          description:
            '传球分布、桑基转换、随比赛时间变化的速度区间、最高强度时段、热图，以及 Cohen’s / Fleiss’ κ 信度。',
          cta: '分析工具',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: '导出与分享',
          description:
            '导出标注清单、逐帧编码、融合追踪 CSV/JSON，或合并筛选片段为单个 MP4。',
          cta: '导出数据',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: '开始分析你的第一场比赛',
      licenseNote:
        '科研与教学等非商业用途免费（PolyForm Noncommercial 1.0.0）。',
      allInstallers: '完整安装指南',
      platforms: [
        {
          os: 'macOS',
          detail: 'Apple 芯片（.dmg）',
          cta: '下载 .dmg',
        },
        {
          os: 'Windows',
          detail: 'x64 安装包（.exe / .msi）',
          cta: '下载安装包',
        },
        {
          os: 'Linux',
          detail: '便携包（.AppImage）',
          cta: '下载 .AppImage',
        },
      ],
      quickLinks: [
        { label: '快速开始', href: 'fundamentals/getting-started/' },
        { label: '工作区', href: 'fundamentals/workspace/' },
        { label: '键盘快捷键', href: 'reference/keyboard-shortcuts/' },
        { label: 'CSV 格式', href: 'reference/csv-format/' },
      ],
    },
    downloadPage: {
      latestReleaseCta: '下载最新版本',
      changelogCta: '更新日志',
      platformsHeading: '选择系统',
      platforms: [
        {
          os: 'macOS 13 或更新（Apple 芯片）',
          files: ['.dmg'],
          steps: [
            '在 GitHub 最新发布页下载 `.dmg` 镜像。',
            '打开镜像并将 DataballPro 拖入「应用程序」。',
            '如果 macOS 提示应用已损坏，在「终端」运行 `xattr -cr /Applications/DataballPro.app` 后再打开。应用目前没有签名。',
            '可在 DataballPro → Settings（`Cmd + ,`）中切换语言和主题。',
          ],
          updateHint: '更新：DataballPro → 检查更新…',
        },
        {
          os: 'Windows (x64)',
          files: ['x64-setup.exe', '.msi'],
          steps: [
            '个人电脑下载 `x64-setup.exe`，集中管理设备选用 `.msi`。',
            '运行安装程序并完成向导。如果出现 SmartScreen 警告，点击「更多信息」，再点击「仍要运行」。安装包目前没有签名。',
            '建议项目名称和路径尽量简短，仅使用英文字母、数字、`_` 和 `-`。',
          ],
          updateHint: '更新：标题栏 菜单 → 检查更新…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            '在 GitHub 最新发布页下载 `.AppImage` 文件。需要 glibc 2.38 或更新，例如 Ubuntu 24.04。',
            '赋予可执行权限（`chmod +x DataballPro*.AppImage`）。',
            '直接运行即可，无需系统级安装。',
          ],
          updateHint: '更新：下载最新版 AppImage 替换即可。',
        },
      ],
      compatibilityHeading: '支持格式',
      compatibilityRows: [
        {
          area: '视频文件',
          support:
            'MP4、MOV、AVI、MKV、WebM、M4V（战术标注中超过 1080p 或 HDR 片段自动生成代理）',
        },
        {
          area: '实时采集',
          support:
            '网页播放器、RTSP / RTMP / HLS 流、摄像头与采集卡（YouTube 流可搭配 yt-dlp）',
        },
        {
          area: '追踪数据',
          support:
            'TRACAB + Opta F24/F7（25 fps）、TGV + Match XML（10/25 fps）、FIFA EFI（50 fps）、CSV（任意帧率）',
        },
        {
          area: '导出格式',
          support:
            '标注列表、逐帧标注、事件数据、融合追踪数据（CSV / JSON）、MP4 剪辑与烧录视频',
        },
      ],
      licenseHeading: '许可协议',
      licenseBody:
        '采用 PolyForm Noncommercial 1.0.0：科研、教学及其他非商业用途免费；商业用途需另行获取许可。',
      licenseLinkLabel: 'PolyForm Noncommercial 1.0.0',
      nextStepHeading: '创建第一个项目',
      nextStepBody: '导入比赛视频、配置 Code Window 布局或开始实时录制。',
      nextStepCta: '快速开始',
    },
    footer: {
      license: 'PolyForm Noncommercial 1.0.0',
      columns: [
        {
          title: '产品',
          links: [
            { label: '概览', href: '' },
            { label: '功能', href: '#capabilities' },
            { label: '下载', href: 'download/' },
            { label: '更新日志', href: EXTERNAL_URLS.releases, external: true },
          ],
        },
        {
          title: '文档',
          links: [
            { label: '快速开始', href: 'fundamentals/getting-started/' },
            { label: 'Code Window', href: 'annotation/code-window/' },
            { label: '战术标注', href: 'telestration/effects/' },
            { label: '2D 球场', href: 'tracking/pitch-panel/' },
            { label: '分析工具', href: 'analysis/tools/' },
          ],
        },
        {
          title: '参考',
          links: [
            { label: '键盘快捷键', href: 'reference/keyboard-shortcuts/' },
            { label: 'CSV 格式', href: 'reference/csv-format/' },
            { label: '偏好设置', href: 'reference/preferences/' },
            { label: '导出数据', href: 'sharing/export/' },
          ],
        },
        {
          title: '项目',
          links: [
            { label: 'GitHub', href: EXTERNAL_URLS.repo, external: true },
            { label: '反馈问题', href: EXTERNAL_URLS.issues, external: true },
            { label: '许可协议', href: EXTERNAL_URLS.license, external: true },
          ],
        },
      ],
    },
  },

  de: {
    brandName: 'DataballPro',
    metaHomeTitle: 'DataballPro — Fußball-Video- & Leistungsanalyse',
    metaHomeDescription:
      'Desktop-Software für Fußball-Videoannotation, synchronisierte 2D-Tracking-Daten, spielerfolgende Telestration und Leistungsanalyse.',
    nav: {
      features: 'Funktionen',
      docs: 'Dokumentation',
      download: 'Download',
      changelog: 'Changelog',
      menuOpen: 'Navigationsmenü öffnen',
      menuClose: 'Navigationsmenü schließen',
      mainNavLabel: 'Hauptnavigation',
      languageLabel: 'Sprache',
      themeLabel: 'Design',
      switchToLight: 'Zum hellen Design wechseln',
      switchToDark: 'Zum dunklen Design wechseln',
    },
    breadcrumbs: {
      docsRoot: 'Docs',
      ariaLabel: 'Brotkrumen-Navigation',
    },
    hero: {
      headline: 'Vom Spielvideo zu strukturierten taktischen Erkenntnissen.',
      subheadline:
        'Ereignisse annotieren, 2D-Tracking synchronisieren, auf Clips zeichnen und lokal in einem Arbeitsbereich auswerten.',
      primaryCta: 'DataballPro herunterladen',
      secondaryCta: 'Dokumentation',
      tabs: {
        workspace: 'Arbeitsbereich',
        pitch: '2D-Spielfeld',
        analytics: 'Analyse',
      },
      pitchToggle: {
        voronoi: 'Voronoi',
        convexHull: 'Konvexe Hülle',
        pause: 'Pause',
        play: 'Abspielen',
      },
      analyticsToggle: {
        events: 'Ereignisse',
        passes: 'Pässe',
        physical: 'Physisch',
        areas: 'Bereiche',
      },
      alts: {
        workspace:
          'DataballPro-Arbeitsbereich mit Spielvideo, synchronisiertem 2D-Spielfeld und Mehrspur-Zeitleiste',
        voronoi:
          'Animiertes 2D-Fußballfeld mit Voronoi-Raumkontrollzellen in Bewegung',
        convexHull:
          'Animiertes 2D-Fußballfeld mit konvexen Hüllen beider Teams samt Fläche, Länge und Breite',
        events:
          'Ereignis-Explorer mit Pässen, Schüssen, Dribblings und Tacklings samt Ereignisliste und Clip-Vorschau',
        passes:
          'Pass-Ansicht im Ereignis-Explorer mit Passwegen, Passquote und Clip-Vorschau',
        physical:
          'Tabelle Physische Metriken mit Gesamtdistanz, Geschwindigkeitszonen sowie Maximal- und Durchschnittsgeschwindigkeit',
        areas:
          'Bereichsansicht der Spieler-Heatmap mit Aufenthaltsanteil auf dem rechten Flügel',
      },
    },
    workflow: {
      heading: 'Ein nahtloser Workflow',
      steps: [
        {
          num: '01',
          title: 'Importieren',
          summary:
            'Spielvideos oder Live-Streams mit optionalem Tracking laden.',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: 'Annotieren',
          summary: 'Phasen mit eigenen Schaltflächen und Kürzeln codieren.',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: 'Visualisieren',
          summary:
            '2D-Overlays prüfen und spielerfolgende Telestration zeichnen.',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: 'Analysieren',
          summary: 'Pässe, Übergänge, Laufzonen, Heatmaps und κ vergleichen.',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: 'Exportieren',
          summary: 'CSV, JSON, Tracking-Tabellen oder MP4-Playlists ausgeben.',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: 'Für die Fußballanalyse entwickelt.',
      browseAll: 'Alle Docs',
      spotlights: [
        {
          title: 'Synchronisiertes 2D-Tracking-Spielfeld',
          description:
            'Gleicht TRACAB, Opta, TGV, FIFA EFI oder CSV per Offset und Drift ab und blendet Voronoi, Konvexe Hüllen, Formationen und Deckung ein.',
          cta: 'Tracking- & Spielfeld-Docs',
          href: 'tracking/pitch-panel/',
          imageAlt:
            'DataballPro 2D-Spielfeld im Rasen-Design mit nummerierten roten und blauen Spielern sowie gelbem Ball',
          syncAlt:
            'Synchronisationsleiste mit Datenzeit, Offset-Regelung, Drift-Faktor und Fadenkreuz-Ausrichtung',
        },
        {
          title: 'Mehrspur-Zeitleiste & Code Window',
          description:
            'Mit eigenen oder FIFA-Vorlagen codieren, Clips am Abspielkopf einrasten, Überlappungen prüfen und Matrix-Zählungen direkt abspielen.',
          cta: 'Zeitleisten- & Coding-Docs',
          href: 'annotation/timeline/',
          imageAlt:
            'DataballPro Code Window im Bearbeitungsmodus mit Phasen-Schaltflächen, Zusatzmerkmalen, Teams und Eigenschaften',
          detailsAlt:
            'Mehrspur-Annotationszeitleiste mit farbigen Kategorien, rotem Abspielkopf und ausgewähltem Clip',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: 'Video & Live-Aufnahme',
          description:
            'Bildgenaues Steppen, 0,25x–2x Tempo, Zuschnitt sowie Live-Aufnahme von Streams oder Capture-Karten.',
          cta: 'Wiedergabe',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: 'Telestration',
          description:
            '17 Werkzeuge, automatische Feldkalibrierung, Spieler-Tags, Standbilder und Burn-in-MP4-Export.',
          cta: 'Effekte',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: 'Leistungsanalyse',
          description:
            'Passkarten, Sankey-Übergänge, Geschwindigkeitszonen im Spielverlauf, intensivste Abschnitte, Heatmaps sowie Cohen’s und Fleiss’ κ.',
          cta: 'Analyse',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: 'Export & Teilen',
          description:
            'Gefilterte Annotationen, Frame-Tabellen, kombinierte Tracking-CSVs/JSONs oder MP4-Schnitte exportieren.',
          cta: 'Export',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: 'Starte deine erste Spielanalyse',
      licenseNote:
        'Kostenlos für Forschung und Lehre unter PolyForm Noncommercial 1.0.0.',
      allInstallers: 'Installationsanleitung',
      platforms: [
        {
          os: 'macOS',
          detail: 'Apple Silicon (.dmg)',
          cta: '.dmg herunterladen',
        },
        {
          os: 'Windows',
          detail: 'x64-Setup (.exe / .msi)',
          cta: 'Installer laden',
        },
        {
          os: 'Linux',
          detail: 'Portabel (.AppImage)',
          cta: '.AppImage laden',
        },
      ],
      quickLinks: [
        { label: 'Erste Schritte', href: 'fundamentals/getting-started/' },
        { label: 'Arbeitsbereich', href: 'fundamentals/workspace/' },
        { label: 'Tastenkürzel', href: 'reference/keyboard-shortcuts/' },
        { label: 'CSV-Format', href: 'reference/csv-format/' },
      ],
    },
    downloadPage: {
      latestReleaseCta: 'Neueste Version laden',
      changelogCta: 'Versionshinweise',
      platformsHeading: 'Plattformen',
      platforms: [
        {
          os: 'macOS ab 13 (Apple Silicon)',
          files: ['.dmg'],
          steps: [
            'Lade das `.dmg`-Image aus dem neuesten GitHub-Release herunter.',
            'Öffne das Image und ziehe DataballPro in „Programme“.',
            'Meldet macOS, die App sei beschädigt, führe im Terminal `xattr -cr /Applications/DataballPro.app` aus und öffne sie erneut. Die App ist noch nicht signiert.',
            'Sprache und Design lassen sich unter DataballPro → Einstellungen (`Cmd + ,`) ändern.',
          ],
          updateHint: 'Updates: DataballPro → Nach Updates suchen…',
        },
        {
          os: 'Windows (x64)',
          files: ['x64-setup.exe', '.msi'],
          steps: [
            'Lade `x64-setup.exe` für Einzelplätze oder `.msi` für verwaltete Geräte.',
            'Starte den Installer und folge den Schritten. Warnt Windows SmartScreen, klicke auf „Weitere Informationen“ und dann auf „Trotzdem ausführen“. Der Installer ist noch nicht signiert.',
            'Verwende kurze Projektnamen und Pfade mit Buchstaben, Ziffern, `_` und `-`.',
          ],
          updateHint: 'Updates: Menü → Nach Updates suchen…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            'Lade das `.AppImage` aus dem neuesten GitHub-Release herunter. Es braucht glibc 2.38 oder neuer, etwa in Ubuntu 24.04.',
            'Mache die Datei ausführbar (`chmod +x DataballPro*.AppImage`).',
            'Direkt starten — keine systemweite Installation nötig.',
          ],
          updateHint: 'Updates: durch das jeweils neueste AppImage ersetzen.',
        },
      ],
      compatibilityHeading: 'Unterstützte Formate',
      compatibilityRows: [
        {
          area: 'Video',
          support:
            'MP4, MOV, AVI, MKV, WebM, M4V (automatischer Proxy für >1080p oder HDR in der Telestration)',
        },
        {
          area: 'Live-Aufnahme',
          support:
            'Web-Player, RTSP / RTMP / HLS-Streams, Kameras & Capture-Karten (yt-dlp optional für YouTube)',
        },
        {
          area: 'Tracking-Daten',
          support:
            'TRACAB + Opta F24/F7 (25 fps), TGV + Match XML (10/25 fps), FIFA EFI (50 fps), CSV (beliebige fps)',
        },
        {
          area: 'Exporte',
          support:
            'Annotationsliste, Bild-für-Bild, Ereignisdaten, kombiniertes Tracking (CSV / JSON), MP4-Clips & Burn-in',
        },
      ],
      licenseHeading: 'Lizenz',
      licenseBody:
        'Veröffentlicht unter PolyForm Noncommercial 1.0.0: kostenlos für Forschung, Lehre und weitere nichtkommerzielle Nutzung. Kommerzielle Nutzung erfordert eine separate Lizenz.',
      licenseLinkLabel: 'PolyForm Noncommercial 1.0.0',
      nextStepHeading: 'Erstes Projekt anlegen',
      nextStepBody:
        'Spielvideo öffnen, Code Window einrichten oder direkt live aufnehmen.',
      nextStepCta: 'Erste Schritte',
    },
    footer: {
      license: 'PolyForm Noncommercial 1.0.0',
      columns: [
        {
          title: 'Produkt',
          links: [
            { label: 'Übersicht', href: '' },
            { label: 'Funktionen', href: '#capabilities' },
            { label: 'Download', href: 'download/' },
            {
              label: 'Changelog',
              href: EXTERNAL_URLS.releases,
              external: true,
            },
          ],
        },
        {
          title: 'Dokumentation',
          links: [
            { label: 'Erste Schritte', href: 'fundamentals/getting-started/' },
            { label: 'Code Window', href: 'annotation/code-window/' },
            { label: 'Telestration', href: 'telestration/effects/' },
            { label: '2D-Spielfeld', href: 'tracking/pitch-panel/' },
            { label: 'Analyse-Tools', href: 'analysis/tools/' },
          ],
        },
        {
          title: 'Referenz',
          links: [
            { label: 'Tastenkürzel', href: 'reference/keyboard-shortcuts/' },
            { label: 'CSV-Format', href: 'reference/csv-format/' },
            { label: 'Einstellungen', href: 'reference/preferences/' },
            { label: 'Daten exportieren', href: 'sharing/export/' },
          ],
        },
        {
          title: 'Projekt',
          links: [
            { label: 'GitHub', href: EXTERNAL_URLS.repo, external: true },
            {
              label: 'Problem melden',
              href: EXTERNAL_URLS.issues,
              external: true,
            },
            { label: 'Lizenz', href: EXTERNAL_URLS.license, external: true },
          ],
        },
      ],
    },
  },
}
