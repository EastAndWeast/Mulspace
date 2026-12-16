import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { BuiltinFeatureModuleId } from '@wb/contracts'

export interface ModuleErrorBoundaryProps {
  moduleId: BuiltinFeatureModuleId
  moduleName: string
  children: ReactNode
  compact?: boolean
  onDisableModule?: (moduleId: BuiltinFeatureModuleId) => void
  onReportError?: (moduleId: BuiltinFeatureModuleId, message: string) => void
  onOpenFeedback?: () => void
  onClose?: () => void
}

interface ModuleErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ModuleErrorBoundary extends Component<
  ModuleErrorBoundaryProps,
  ModuleErrorBoundaryState
> {
  override state: ModuleErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  }

  static getDerivedStateFromError(error: Error): ModuleErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message?.trim() || '模块渲染发生未知异常',
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const message = error?.message?.trim() || '模块渲染异常'
    console.error(`[module:${this.props.moduleId}] render failure`, error, info.componentStack)
    this.props.onReportError?.(this.props.moduleId, message)
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '' })
  }

  private handleDisable = (): void => {
    this.props.onDisableModule?.(this.props.moduleId)
    this.props.onClose?.()
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div
        className={`wb-module-error${this.props.compact ? ' wb-module-error--compact' : ''}`}
        role="alert"
        data-module-error={this.props.moduleId}
      >
        <div className="wb-module-error__title">{this.props.moduleName} 暂时不可用</div>
        <div className="wb-module-error__desc">
          该功能模块在运行过程中发生异常，已通过安全边界隔离，不会影响浏览器核心浏览。
        </div>
        {this.state.errorMessage ? (
          <div className="wb-module-error__detail">{this.state.errorMessage}</div>
        ) : null}
        <div className="wb-module-error__actions">
          <button
            type="button"
            className="wb-module-error__btn wb-module-error__btn--primary"
            onClick={this.handleRetry}
          >
            重试
          </button>
          {this.props.onDisableModule ? (
            <button
              type="button"
              className="wb-module-error__btn wb-module-error__btn--danger"
              onClick={this.handleDisable}
            >
              停用该模块
            </button>
          ) : null}
          {this.props.onOpenFeedback ? (
            <button
              type="button"
              className="wb-module-error__btn"
              onClick={() => this.props.onOpenFeedback?.()}
            >
              提交反馈
            </button>
          ) : null}
          {this.props.onClose ? (
            <button type="button" className="wb-module-error__btn" onClick={this.props.onClose}>
              关闭
            </button>
          ) : null}
        </div>
      </div>
    )
  }
}
