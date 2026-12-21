import { CheckCircle2, EyeOff, Globe, Languages, Mic, Shield } from 'lucide-react'

export type ScenarioVisualVariant = 'operations' | 'client' | 'workspace' | 'meeting'

interface ScenarioVisualProps {
  variant: ScenarioVisualVariant
}

function WindowDots() {
  return (
    <span className="mock-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

export function ScenarioVisual({ variant }: ScenarioVisualProps) {
  if (variant === 'operations') {
    return (
      <div className="mock-stage mock-stage--lavender" role="img" aria-label="界面示意：多个店铺账号在独立空间同时保持登录，各自使用不同网络线路">
        <div className="mock-window">
          <div className="mock-topbar">
            <WindowDots />
            <span className="mock-url">shop.example.com</span>
            <span className="mock-tag">界面示意</span>
          </div>

          <div className="mock-split">
            <div className="mock-rail" aria-hidden="true">
              <div className="mock-rail__item is-active">
                <span className="mock-dot mock-dot--blue" />
                <span>店铺 A</span>
              </div>
              <div className="mock-rail__item">
                <span className="mock-dot mock-dot--green" />
                <span>店铺 B</span>
              </div>
              <div className="mock-rail__item">
                <span className="mock-dot mock-dot--amber" />
                <span>主号</span>
              </div>
            </div>

            <div className="mock-canvas">
              <div className="mock-account-row is-active">
                <div className="mock-account-row__top">
                  <span className="mock-account-row__name">
                    <span className="mock-dot mock-dot--blue" />
                    店铺 A · 运营号 01
                  </span>
                  <span className="mock-pill mock-pill--green">
                    <CheckCircle2 size={11} strokeWidth={2.4} aria-hidden="true" />
                    已登录
                  </span>
                </div>
                <div className="mock-account-row__meta">
                  <span className="mock-mini-chip">线路 A</span>
                  <span className="mock-mini-text">独立登录状态</span>
                </div>
              </div>

              <div className="mock-account-row">
                <div className="mock-account-row__top">
                  <span className="mock-account-row__name">
                    <span className="mock-dot mock-dot--green" />
                    店铺 B · 运营号 02
                  </span>
                  <span className="mock-pill mock-pill--blue">同时在线</span>
                </div>
                <div className="mock-account-row__meta">
                  <span className="mock-mini-chip">线路 B</span>
                  <span className="mock-mini-text">独立登录状态</span>
                </div>
              </div>

              <p className="mock-canvas__note">同一网站多个账号，各自在线不互踢</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (variant === 'client') {
    return (
      <div className="mock-stage mock-stage--pistachio" role="img" aria-label="界面示意：WhatsApp 网页版收发双向翻译与 Google Meet 置顶中英双语字幕">
        <div className="mock-window">
          <div className="mock-topbar">
            <WindowDots />
            <span className="mock-url">
              <Globe size={11} strokeWidth={2.2} aria-hidden="true" />
              WhatsApp Web
            </span>
            <span className="mock-tag">界面示意</span>
          </div>

          <div className="mock-chat">
            <div className="mock-bubble">
              <p className="mock-bubble__orig">Can you send the latest price list?</p>
              <p className="mock-bubble__zh">
                <Languages size={11} strokeWidth={2.2} aria-hidden="true" />
                能发一下最新报价单吗？
              </p>
            </div>

            <div className="mock-compose">
              <div className="mock-compose__input">
                <span className="mock-compose__zh">明天上午发您</span>
                <span className="mock-kbd">Enter</span>
              </div>
              <div className="mock-compose__out">
                <span>I&apos;ll send it tomorrow morning.</span>
                <span className="mock-pill mock-pill--blue">商务语气</span>
              </div>
            </div>
          </div>
        </div>

        <div className="mock-meet-strip">
          <div className="mock-meet-strip__head">
            <span className="mock-meet-strip__badge">
              <Mic size={11} strokeWidth={2.2} aria-hidden="true" />
              Google Meet 置顶字幕
            </span>
            <span className="mock-meet-strip__hide">
              <EyeOff size={10} strokeWidth={2.2} aria-hidden="true" />
              共享隐藏
            </span>
          </div>
          <p className="mock-meet-strip__en">Let&apos;s confirm the shipping date.</p>
          <p className="mock-meet-strip__zh">我们来确认一下发货日期。</p>
        </div>
      </div>
    )
  }

  if (variant === 'meeting') {
    return (
      <div className="mock-stage mock-stage--pistachio" role="img" aria-label="界面示意：Google Meet 会议同传助手置顶中英双语字幕与中文转英文提词">
        <div className="mock-window mock-window--dark">
          <div className="mock-topbar mock-topbar--dark">
            <span className="mock-meet-strip__badge">
              <Mic size={12} strokeWidth={2.2} aria-hidden="true" />
              Google Meet 同传助手 (Beta)
            </span>
            <span className="mock-tag mock-tag--dark">界面示意</span>
          </div>

          <div className="mock-meet-body">
            <div className="mock-meet-line">
              <span className="mock-meet-speaker">客户 · 实时字幕</span>
              <p className="mock-meet-en-lg">Could we confirm the MOQ and lead time today?</p>
              <p className="mock-meet-zh-lg">我们今天能确认一下起订量和交货周期吗？</p>
            </div>

            <div className="mock-meet-prompt">
              <div className="mock-meet-prompt__top">
                <span>我要说（中文 → 英文提词）</span>
                <span className="mock-meet-strip__hide">
                  <EyeOff size={10} strokeWidth={2.2} aria-hidden="true" />
                  共享屏幕自动隐藏
                </span>
              </div>
              <p className="mock-meet-prompt__zh">起订量 500 件，交期大约两周。</p>
              <p className="mock-meet-prompt__en">The MOQ is 500 units, with a lead time of about two weeks.</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="mock-stage mock-stage--sky" role="img" aria-label="界面示意：管理员号、测试号与个人号在各自独立空间并行在线">
      <div className="mock-window">
        <div className="mock-topbar">
          <WindowDots />
          <span className="mock-url">app.company.com</span>
          <span className="mock-tag">界面示意</span>
        </div>

        <div className="mock-split">
          <div className="mock-rail" aria-hidden="true">
            <div className="mock-rail__item is-active">
              <span className="mock-dot mock-dot--blue" />
              <span>管理员</span>
            </div>
            <div className="mock-rail__item">
              <span className="mock-dot mock-dot--violet" />
              <span>测试号</span>
            </div>
            <div className="mock-rail__item">
              <span className="mock-dot mock-dot--slate" />
              <span>个人号</span>
            </div>
          </div>

          <div className="mock-canvas">
            <div className="mock-account-row is-active">
              <div className="mock-account-row__top">
                <span className="mock-account-row__name">
                  <span className="mock-dot mock-dot--blue" />
                  管理员空间
                </span>
                <span className="mock-pill mock-pill--green">
                  <Shield size={11} strokeWidth={2.4} aria-hidden="true" />
                  独立存储
                </span>
              </div>
              <div className="mock-account-row__meta">
                <span className="mock-mini-text">后台配置与权限管理</span>
              </div>
            </div>

            <div className="mock-account-row">
              <div className="mock-account-row__top">
                <span className="mock-account-row__name">
                  <span className="mock-dot mock-dot--violet" />
                  测试空间
                </span>
                <span className="mock-pill mock-pill--violet">并排对照</span>
              </div>
              <div className="mock-account-row__meta">
                <span className="mock-mini-text">普通用户视角联调</span>
              </div>
            </div>

            <p className="mock-canvas__note">关掉重启后，各身份仍各自保持登录</p>
          </div>
        </div>
      </div>
    </div>
  )
}
