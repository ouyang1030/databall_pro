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
    metaHomeTitle: 'DataballPro: football video analysis',
    metaHomeDescription:
      'Desktop app for annotating football videos, showing tracking data on a 2D pitch, drawing on clips and analyzing the match.',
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
      headline: 'Annotate and analyze football matches',
      subheadline:
        'Tag events in the match video, follow the players on a 2D pitch, draw on clips, and measure passes and running. Your files stay on your computer.',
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
          'Match video and 2D pitch side by side, with the timeline below',
        voronoi: 'The Voronoi diagram on the 2D pitch',
        convexHull: 'The convex hulls of both teams on the 2D pitch',
        events: 'Event Explorer with passes, shots, dribbles and tackles',
        passes: 'The routes of passes in the Event Explorer',
        physical: 'Distances and speeds of each player',
        areas: 'Time a player spent on the right wing',
      },
    },
    workflow: {
      heading: 'How it works',
      steps: [
        {
          num: '01',
          title: 'Import',
          summary:
            'Open a match video or record a live stream, with tracking data if you have it.',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: 'Annotate',
          summary: 'Mark phases and events with your own buttons and keys.',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: 'Visualize',
          summary: 'Watch the players on the 2D pitch and draw on clips.',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: 'Analyze',
          summary:
            'Count passes, transitions and distances, and check how far coders agree.',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: 'Export',
          summary: 'Save tables as CSV or JSON, and clips as MP4.',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: 'Features',
      browseAll: 'All docs',
      spotlights: [
        {
          title: '2D pitch in sync with the video',
          description:
            'Import TRACAB, TGV, FIFA EFI or CSV data and line it up with the video. The pitch can show Voronoi diagrams, convex hulls, formations and marking.',
          cta: 'The Pitch Panel',
          href: 'tracking/pitch-panel/',
          imageAlt: 'The 2D pitch with numbered players and the ball',
          syncAlt: 'The controls that line up the data with the video',
        },
        {
          title: 'Code Window and timeline',
          description:
            'Annotate with your own buttons or the FIFA templates and correct the clips on the timeline. Click a number in the matrix to watch the clips behind it.',
          cta: 'The Timeline',
          href: 'annotation/timeline/',
          imageAlt: 'The Code Window while its buttons are edited',
          detailsAlt: 'The timeline with annotations in rows',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: 'Video and live recording',
          description:
            'Step frame by frame, play at 0.25x to 2x, trim, and record streams or capture cards.',
          cta: 'Playback',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: 'Telestration',
          description:
            '17 effects, many of which can follow players, freeze frames, and export as MP4.',
          cta: 'Effects',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: 'Analysis',
          description:
            'Passes, transitions, speed zones, most demanding passages, heatmaps, and agreement between coders (κ).',
          cta: 'Analysis',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: 'Export',
          description:
            'Annotations, events and tracking data as CSV or JSON, and the clips you choose as one MP4.',
          cta: 'Export',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: 'Download',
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
            'Change the language and the theme under DataballPro → Settings (`Cmd + ,`).',
          ],
          updateHint: 'Updates: DataballPro → Check for Updates…',
        },
        {
          os: 'Windows (x64)',
          files: ['x64-setup.exe', '.msi'],
          steps: [
            'Download `x64-setup.exe` for desktop installs, or `.msi` for managed devices.',
            'Run the installer and follow the prompts. If Windows shows a SmartScreen warning, click More info, then Run anyway. The installer is not signed yet.',
            'Use short project names and folder paths with only unaccented letters, digits, `_` and `-`.',
          ],
          updateHint: 'Updates: Menu → Check for Updates…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            'Download the `.AppImage` file from the latest GitHub release. It needs glibc 2.38 or later, such as in Ubuntu 24.04.',
            'Make it executable (`chmod +x DataballPro*.AppImage`).',
            'Start it. There is nothing to install.',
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
      nextStepBody: 'Open a match video or record a live match.',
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
    metaHomeTitle: 'DataballPro：足球视频分析',
    metaHomeDescription:
      '桌面应用：给足球比赛视频做标注，在 2D 球场上看追踪数据，在片段上画图，分析比赛。',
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
      headline: '标注和分析足球比赛',
      subheadline:
        '给比赛视频打标注，在 2D 球场上看球员位置，在片段上画图，统计传球和跑动。文件都留在你的电脑上。',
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
        workspace: '比赛视频和 2D 球场并排，下方是时间线',
        voronoi: '2D 球场上的沃罗诺伊图',
        convexHull: '2D 球场上两队的凸包',
        events: '事件探索里的传球、射门、盘带和抢断',
        passes: '事件探索里的传球路线',
        physical: '每名球员的距离和速度',
        areas: '一名球员在右路停留的时间',
      },
    },
    workflow: {
      heading: '使用流程',
      steps: [
        {
          num: '01',
          title: '导入',
          summary: '打开比赛视频或录制直播，有追踪数据就一起导入。',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: '标注',
          summary: '用自己的按钮和快捷键标注阶段和事件。',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: '查看',
          summary: '在 2D 球场上看球员，在片段上画图。',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: '分析',
          summary: '统计传球、转换和跑动，检查标注是否一致。',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: '导出',
          summary: '表格存成 CSV 或 JSON，片段存成 MP4。',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: '功能',
      browseAll: '全部文档',
      spotlights: [
        {
          title: '和视频同步的 2D 球场',
          description:
            '导入 TRACAB、TGV、FIFA EFI 或 CSV 数据，和视频对齐。球场上可以显示沃罗诺伊图、凸包、阵型和盯防。',
          cta: 'Pitch 面板',
          href: 'tracking/pitch-panel/',
          imageAlt: '2D 球场，带号码的球员和球',
          syncAlt: '让数据和视频对齐的控件',
        },
        {
          title: 'Code Window 和时间线',
          description:
            '用自己的按钮或 FIFA 模板标注，在时间线上修改片段。点击矩阵里的数字，就能播放对应的片段。',
          cta: '时间线',
          href: 'annotation/timeline/',
          imageAlt: '正在编辑按钮的 Code Window',
          detailsAlt: '时间线，标注按类别分行',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: '视频和直播录制',
          description: '逐帧查看，0.25x 到 2x 变速，裁剪，录制直播流或采集卡。',
          cta: '视频播放',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: '战术标注',
          description:
            '17 种效果，不少可以跟随球员。可以定格画面，导出成 MP4。',
          cta: '效果库',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: '分析',
          description:
            '传球、转换、速度区间、最高强度时段、热力图，以及标注者之间的一致性（κ）。',
          cta: '分析工具',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: '导出',
          description:
            '标注、事件和追踪数据存成 CSV 或 JSON，选中的片段合成一个 MP4。',
          cta: '导出数据',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: '下载',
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
            '可在 DataballPro → 设置（`Cmd + ,`）中切换语言和主题。',
          ],
          updateHint: '更新：DataballPro → 检查更新…',
        },
        {
          os: 'Windows (x64)',
          files: ['x64-setup.exe', '.msi'],
          steps: [
            '个人电脑下载 `x64-setup.exe`，集中管理设备选用 `.msi`。',
            '运行安装程序并完成向导。如果出现 SmartScreen 警告，点击「更多信息」，再点击「仍要运行」。安装包目前没有签名。',
            '项目名称和路径尽量短，只用英文字母、数字、`_` 和 `-`。',
          ],
          updateHint: '更新：标题栏 菜单 → 检查更新…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            '在 GitHub 最新发布页下载 `.AppImage` 文件。需要 glibc 2.38 或更新，例如 Ubuntu 24.04。',
            '赋予可执行权限（`chmod +x DataballPro*.AppImage`）。',
            '直接运行，不需要安装。',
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
      nextStepBody: '打开比赛视频，或录制一场直播。',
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
    metaHomeTitle: 'DataballPro: Fußball-Videoanalyse',
    metaHomeDescription:
      'Desktop-App, um Fußballvideos zu annotieren, Tracking-Daten auf einem 2D-Spielfeld zu zeigen, auf Clips zu zeichnen und das Spiel auszuwerten.',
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
      headline: 'Fußballspiele annotieren und auswerten',
      subheadline:
        'Markiere Ereignisse im Spielvideo, verfolge die Spieler auf einem 2D-Spielfeld, zeichne auf Clips und miss Pässe und Laufwege. Deine Dateien bleiben auf deinem Computer.',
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
          'Spielvideo und 2D-Spielfeld nebeneinander, darunter die Zeitleiste',
        voronoi: 'Das Voronoi-Diagramm auf dem 2D-Spielfeld',
        convexHull: 'Die konvexen Hüllen beider Teams auf dem 2D-Spielfeld',
        events:
          'Ereignis-Explorer mit Pässen, Schüssen, Dribblings und Tacklings',
        passes: 'Passwege im Ereignis-Explorer',
        physical: 'Distanzen und Geschwindigkeiten jedes Spielers',
        areas: 'Zeit eines Spielers auf dem rechten Flügel',
      },
    },
    workflow: {
      heading: 'Ablauf',
      steps: [
        {
          num: '01',
          title: 'Importieren',
          summary:
            'Öffne ein Spielvideo oder nimm einen Livestream auf, bei Bedarf mit Tracking-Daten.',
          href: 'fundamentals/getting-started/',
        },
        {
          num: '02',
          title: 'Annotieren',
          summary:
            'Markiere Phasen und Ereignisse mit eigenen Schaltflächen und Tasten.',
          href: 'annotation/code-window/',
        },
        {
          num: '03',
          title: 'Visualisieren',
          summary:
            'Sieh die Spieler auf dem 2D-Spielfeld und zeichne auf Clips.',
          href: 'tracking/pitch-panel/',
        },
        {
          num: '04',
          title: 'Analysieren',
          summary:
            'Zähle Pässe, Übergänge und Distanzen und prüfe, wie weit Codierer übereinstimmen.',
          href: 'analysis/tools/',
        },
        {
          num: '05',
          title: 'Exportieren',
          summary: 'Speichere Tabellen als CSV oder JSON und Clips als MP4.',
          href: 'sharing/export/',
        },
      ],
    },
    capabilities: {
      heading: 'Funktionen',
      browseAll: 'Zur Dokumentation',
      spotlights: [
        {
          title: '2D-Spielfeld, synchron zum Video',
          description:
            'Importiere Daten von TRACAB, TGV, FIFA EFI oder als CSV und gleiche sie mit dem Video ab. Das Spielfeld kann Voronoi-Diagramme, konvexe Hüllen, Formationen und Deckung zeigen.',
          cta: 'Das Pitch-Panel',
          href: 'tracking/pitch-panel/',
          imageAlt: 'Das 2D-Spielfeld mit nummerierten Spielern und Ball',
          syncAlt: 'Die Steuerung, die Daten und Video abgleicht',
        },
        {
          title: 'Code Window und Zeitleiste',
          description:
            'Annotiere mit eigenen Schaltflächen oder den FIFA-Vorlagen und korrigiere die Clips auf der Zeitleiste. Ein Klick auf eine Zahl der Matrix spielt die Clips dazu ab.',
          cta: 'Die Zeitleiste',
          href: 'annotation/timeline/',
          imageAlt: 'Das Code Window beim Bearbeiten der Schaltflächen',
          detailsAlt: 'Die Zeitleiste mit Annotationen in Zeilen',
        },
      ],
      modules: [
        {
          icon: 'video',
          title: 'Video und Live-Aufnahme',
          description:
            'Bild für Bild ansehen, mit 0,25x bis 2x abspielen, zuschneiden und Streams oder Capture-Karten aufnehmen.',
          cta: 'Wiedergabe',
          href: 'fundamentals/video-playback/',
        },
        {
          icon: 'telestration',
          title: 'Telestration',
          description:
            '17 Effekte, von denen viele Spielern folgen können, Standbilder und Export als MP4.',
          cta: 'Effekte',
          href: 'telestration/effects/',
        },
        {
          icon: 'analytics',
          title: 'Analyse',
          description:
            'Pässe, Übergänge, Geschwindigkeitszonen, intensivste Abschnitte, Heatmaps und Übereinstimmung zwischen Codierern (κ).',
          cta: 'Analyse',
          href: 'analysis/tools/',
        },
        {
          icon: 'export',
          title: 'Export',
          description:
            'Annotationen, Ereignisse und Tracking-Daten als CSV oder JSON und ausgewählte Clips als eine MP4.',
          cta: 'Export',
          href: 'sharing/export/',
        },
      ],
    },
    getStarted: {
      heading: 'Download',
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
            'Verwende kurze Projektnamen und Pfade, nur mit Buchstaben ohne Umlaute, Ziffern, `_` und `-`.',
          ],
          updateHint: 'Updates: Menü → Nach Updates suchen…',
        },
        {
          os: 'Linux (x86_64)',
          files: ['.AppImage'],
          steps: [
            'Lade das `.AppImage` aus dem neuesten GitHub-Release herunter. Es braucht glibc 2.38 oder neuer, etwa in Ubuntu 24.04.',
            'Mache die Datei ausführbar (`chmod +x DataballPro*.AppImage`).',
            'Starte sie. Eine Installation ist nicht nötig.',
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
      nextStepBody: 'Öffne ein Spielvideo oder nimm ein Spiel live auf.',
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
