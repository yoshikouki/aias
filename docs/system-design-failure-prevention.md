# システム設計上の失敗予防パターン

## はじめに

このドキュメントは、実際のwebFetchツール不具合の経験から得られた、システム設計における失敗予防の重要な知見をまとめたものです。

## 今回の事例：webFetchツール「使えない」問題

### 発生した現象
- ユーザー報告：「RSSが動いていない」
- 実際の状況：RSS機能は動作していたが、webFetchツールがGeminiに認識されていなかった
- 結果：「WebFetchツールが使えない」エラーメッセージが繰り返し表示

### 根本原因の3層分析

#### 1. 技術的原因（表面層）
- Mastra Agent APIの誤用：`agent.text()` → `agent.generate()`（正しい）
- システムプロンプトでのツール指示不足
- ツール実行の検証機能がなかった

#### 2. プロセス的原因（中間層）
- 外部ライブラリ（Mastra）のAPI確認不足
- ツール機能の単体テスト不足
- 本番環境での機能監視不足

#### 3. 設計思想的原因（深層）
- **「動いているはず」の危険な仮定**
- **沈黙故障（Silent Failure）の看過**
- **観察可能性（Observability）の軽視**

## 設計原則による予防策

### 1. 契約駆動設計 (Contract-First Design)

#### 問題
外部依存（ツール、API、ライブラリ）の動作を「期待」に基づいて実装

#### 解決策
```typescript
// ツール実行契約の明示的定義
interface ToolExecutionContract {
  toolName: string;
  input: any;
  executed: boolean;
  output?: any;
  error?: string;
  timestamp: Date;
}

// 実行監視付きラッパー
class ContractualAgent {
  async executeWithContract(messages: any[]): Promise<{
    response: any;
    contracts: ToolExecutionContract[];
  }> {
    const contracts: ToolExecutionContract[] = [];
    
    // ツール実行を追跡
    const response = await this.agent.generate(messages, {
      onToolCall: (tool, input) => {
        contracts.push({
          toolName: tool.name,
          input,
          executed: false,
          timestamp: new Date()
        });
      },
      onToolResult: (tool, result) => {
        const contract = contracts.find(c => c.toolName === tool.name);
        if (contract) {
          contract.executed = true;
          contract.output = result;
        }
      }
    });
    
    return { response, contracts };
  }
}
```

#### 利点
- ツールが実際に実行されたか確認できる
- 失敗の早期発見
- デバッグ情報の構造化

### 2. Fail-Fast 原則

#### 問題
重要な機能の故障が本番環境で発見される

#### 解決策
```typescript
// 起動時の重要機能検証
class SystemHealthValidator {
  async validateCriticalFunctions(): Promise<void> {
    const validations = [
      this.validateWebFetch(),
      this.validateDatabaseConnection(),
      this.validateExternalAPIs()
    ];
    
    const results = await Promise.allSettled(validations);
    const failures = results.filter(r => r.status === 'rejected');
    
    if (failures.length > 0) {
      throw new Error(`Critical system validation failed: ${failures.map(f => f.reason).join(', ')}`);
    }
  }
  
  private async validateWebFetch(): Promise<void> {
    try {
      const testResult = await this.agent.testTool('webFetch', 'https://httpbin.org/get');
      if (!testResult.includes('httpbin')) {
        throw new Error('WebFetch tool not responding correctly');
      }
    } catch (error) {
      throw new Error(`WebFetch validation failed: ${error.message}`);
    }
  }
}

// アプリケーション起動時
async function startApplication() {
  const validator = new SystemHealthValidator();
  await validator.validateCriticalFunctions(); // ここで失敗したら起動しない
  
  // 正常な場合のみ起動続行
  await startMainServices();
}
```

#### 利点
- 問題の早期発見
- 本番環境での予期しない故障を防止
- 運用負荷の軽減

### 3. 観察可能性ファースト設計

#### 問題
システムの内部状態が見えず、問題発生時の調査が困難

#### 解決策
```typescript
// ツール実行状況の常時監視
class ObservableToolExecution {
  private metrics: Map<string, ToolMetrics> = new Map();
  
  async executeWithObservability<T>(
    toolName: string, 
    operation: () => Promise<T>
  ): Promise<T> {
    const startTime = Date.now();
    const metric = this.getOrCreateMetric(toolName);
    
    try {
      logger.info(`[TOOL_START] ${toolName}`);
      const result = await operation();
      
      metric.successCount++;
      metric.lastSuccess = new Date();
      metric.avgExecutionTime = this.updateAverage(
        metric.avgExecutionTime, 
        Date.now() - startTime, 
        metric.successCount
      );
      
      logger.info(`[TOOL_SUCCESS] ${toolName} (${Date.now() - startTime}ms)`);
      return result;
      
    } catch (error) {
      metric.failureCount++;
      metric.lastFailure = new Date();
      metric.lastError = error.message;
      
      logger.error(`[TOOL_FAILURE] ${toolName}: ${error.message}`);
      throw error;
    }
  }
  
  getHealthReport(): Record<string, any> {
    const report = {};
    for (const [tool, metric] of this.metrics) {
      report[tool] = {
        successRate: metric.successCount / (metric.successCount + metric.failureCount),
        avgExecutionTime: metric.avgExecutionTime,
        lastSuccess: metric.lastSuccess,
        lastFailure: metric.lastFailure,
        lastError: metric.lastError
      };
    }
    return report;
  }
}
```

#### 利点
- 問題の早期発見
- 性能劣化の検出
- 障害時の迅速な原因特定

### 4. 継続的ヘルスチェック

#### 問題
時間の経過とともに機能が劣化し、気づかれない

#### 解決策
```typescript
// 定期的な機能検証
class ContinuousHealthChecker {
  private checks: Map<string, HealthCheck> = new Map();
  
  registerCheck(name: string, check: HealthCheck): void {
    this.checks.set(name, check);
  }
  
  async startMonitoring(intervalMs: number = 60000): Promise<void> {
    setInterval(async () => {
      for (const [name, check] of this.checks) {
        try {
          const result = await check.execute();
          if (!result.healthy) {
            await this.handleUnhealthyService(name, result);
          }
        } catch (error) {
          await this.handleCheckError(name, error);
        }
      }
    }, intervalMs);
  }
  
  private async handleUnhealthyService(name: string, result: HealthResult): Promise<void> {
    logger.error(`[HEALTH_ALERT] Service ${name} is unhealthy: ${result.message}`);
    // アラート送信、自動復旧の試行など
  }
}

// 使用例
healthChecker.registerCheck('webFetch', {
  execute: async () => {
    try {
      const response = await webFetchTool.execute({ url: 'https://httpbin.org/get' });
      return { healthy: response.includes('httpbin'), message: 'OK' };
    } catch (error) {
      return { healthy: false, message: error.message };
    }
  }
});
```

### 5. グレースフル・デグラデーション

#### 問題
一つの機能の故障がシステム全体を停止させる

#### 解決策
```typescript
// 機能故障時の代替動作
class ResilientRSSProcessor {
  async processRSSMessage(url: string): Promise<string> {
    try {
      // 第一選択：webFetchツールでの取得・分析
      return await this.processWithWebFetch(url);
    } catch (webFetchError) {
      logger.warn(`WebFetch failed for ${url}, falling back to basic processing: ${webFetchError.message}`);
      
      try {
        // 第二選択：基本的なURL情報のみ提供
        return await this.processBasicUrlInfo(url);
      } catch (basicError) {
        logger.error(`All processing methods failed for ${url}`);
        
        // 第三選択：最低限の情報提供
        return this.createFallbackResponse(url);
      }
    }
  }
  
  private createFallbackResponse(url: string): string {
    return `🔗 リンクを発見しました: ${url}\n\n現在、内容の分析ができません。後ほど再試行いたします。`;
  }
}
```

## システム設計における教訓

### 1. 「動いているはず」の危険性

**問題**: 
- コードが書けても実際に動作するとは限らない
- 特に外部依存（API、ツール、サービス）がある機能は継続的な検証が必要

**対策**:
- 重要機能の定期的な自動テスト
- 実行結果の明示的な検証
- 失敗時の即座のアラート

### 2. 沈黙故障（Silent Failure）の恐怖

**問題**:
- エラーが発生しているが、表面上は正常に見える
- 今回の例：RSS機能は動作していたが、webFetchが失敗していた

**対策**:
- 重要な処理の明示的な成功/失敗ログ
- 期待される結果の検証
- 異常状態の積極的な検出

### 3. 複合システムの脆弱性

**問題**:
- Agent → Tool → Model の連携において、どこか一箇所でも失敗すると全体が機能しない
- 依存関係が複雑になるほど故障点が増加

**対策**:
- 各レイヤーでの独立した検証
- 依存関係の明示的な管理
- 代替手段の準備

### 4. 本番環境での発見の危険性

**問題**:
- 今回は「動かない」という報告で発見されたが、無言で失敗していたら気づかなかった
- ユーザー体験の悪化

**対策**:
- 開発環境でのより厳密なテスト
- ステージング環境での実際のシナリオテスト
- 本番環境での継続的監視

## 実装における具体的指針

### 1. 重要機能の契約明示
```typescript
// 悪い例
async function processRSS(url: string): Promise<string> {
  const result = await someComplexProcess(url);
  return result; // 何が起きたか不明
}

// 良い例
async function processRSS(url: string): Promise<RSSProcessResult> {
  const result = {
    url,
    success: false,
    webFetchExecuted: false,
    analysisCompleted: false,
    errorMessage: null,
    output: null
  };
  
  try {
    result.webFetchExecuted = await this.executeWebFetch(url);
    result.analysisCompleted = await this.analyzeContent();
    result.output = await this.generateSummary();
    result.success = true;
  } catch (error) {
    result.errorMessage = error.message;
  }
  
  return result;
}
```

### 2. 監視の組み込み
```typescript
// システム起動時
async function initializeSystem() {
  // 重要機能のヘルスチェック開始
  await healthChecker.startMonitoring();
  
  // メトリクス収集開始
  await metricsCollector.start();
  
  // アラート設定
  alertManager.configure({
    'webFetch.failureRate': { threshold: 0.1, window: '5m' },
    'rss.processingTime': { threshold: 30000, window: '1m' }
  });
}
```

### 3. テスト戦略の強化
```typescript
// 統合テストでの実際のツール使用検証
describe('RSS Processing Integration', () => {
  it('should actually execute webFetch tool', async () => {
    const processor = new RSSProcessor();
    const result = await processor.process('https://example.com');
    
    // 実際にwebFetchが実行されたことを確認
    expect(result.webFetchExecuted).toBe(true);
    expect(result.toolExecutions).toContain('webFetch');
    expect(result.output).toMatch(/Title:|Content:/);
  });
});
```

## まとめ

今回のwebFetchツール問題から学んだ最も重要な教訓は、**「実装の完了」と「機能の動作」は別物**ということです。

特にAIツール統合のような新しい技術領域では：

1. **契約の明示化**: 何が実行されるべきかを明確に定義
2. **観察可能性**: 何が実際に実行されたかを確認可能に
3. **継続的検証**: 時間の経過とともに劣化しないことを保証
4. **グレースフル・デグラデーション**: 部分的な故障でも最低限の機能を提供

これらの原則を守ることで、より堅牢で信頼性の高いシステムを構築できます。

**重要**: これらの教訓は、コードを破棄しても残る「設計思想」として価値があります。新しい技術や変更する要件に関係なく、適用できる普遍的な知識です。