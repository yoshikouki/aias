/**
 * RSS Digest Generator
 * 半日ごとにRSSリンクをまとめて分析・配信する機能
 */

import { TimeseriesMemoryManager } from '../core/timeseries-memory.js';
import { ChatAgent } from '../agents/chat-agent.js';
import { logger } from '../utils/logger.js';

export interface DigestEntry {
  id: number;
  url: string;
  title: string;
  domain: string;
  category: string;
  relevance: number;
  timestamp: Date;
  summary?: string;
}

export interface RSSDigest {
  period: string;
  totalArticles: number;
  categories: Record<string, DigestEntry[]>;
  highlights: DigestEntry[];
  trends: {
    topDomains: Array<{ domain: string; count: number }>;
    emergingTopics: string[];
  };
  generatedAt: Date;
}

export class RSSDigestGenerator {
  private timeseriesMemory: TimeseriesMemoryManager;
  private chatAgent: ChatAgent;
  private sendMessageCallback?: (channelId: string, platform: string, content: string) => Promise<void>;

  constructor(chatAgent: ChatAgent, databasePath?: string) {
    this.chatAgent = chatAgent;
    this.timeseriesMemory = new TimeseriesMemoryManager(databasePath);
  }

  /**
   * Set callback for sending digest messages
   */
  setSendMessageCallback(callback: (channelId: string, platform: string, content: string) => Promise<void>): void {
    this.sendMessageCallback = callback;
  }

  /**
   * Generate digest for the specified period
   */
  async generateDigest(hoursBack: number = 12): Promise<RSSDigest> {
    logger.info(`Generating RSS digest for the last ${hoursBack} hours`);

    const sinceTime = new Date();
    sinceTime.setHours(sinceTime.getHours() - hoursBack);

    // Get RSS entries from the specified period
    const entries = await this.timeseriesMemory.getEntriesSince(sinceTime);
    
    if (entries.length === 0) {
      logger.info('No RSS entries found for digest period');
      return this.createEmptyDigest(hoursBack);
    }

    logger.info(`Found ${entries.length} RSS entries for digest`);

    // Convert to DigestEntry format
    const digestEntries: DigestEntry[] = entries.map(entry => ({
      id: entry.id,
      url: entry.url || entry.metadata.url as string,
      title: entry.title || entry.metadata.title as string || 'No title',
      domain: entry.domain || entry.metadata.domain as string,
      category: this.categorizeEntry(entry),
      relevance: entry.relevanceScore,
      timestamp: entry.timestamp,
      summary: entry.metadata.summary as string || entry.content?.substring(0, 100)
    }));

    // Group by category
    const categories = this.groupByCategory(digestEntries);
    
    // Select highlights (high relevance articles)
    const highlights = digestEntries
      .filter(entry => entry.relevance >= 0.7)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 5);

    // Generate trends
    const trends = this.generateTrends(digestEntries);

    const digest: RSSDigest = {
      period: `${hoursBack}時間`,
      totalArticles: digestEntries.length,
      categories,
      highlights,
      trends,
      generatedAt: new Date()
    };

    return digest;
  }

  /**
   * Format digest as Discord message
   */
  async formatDigestMessage(digest: RSSDigest): Promise<string> {
    if (digest.totalArticles === 0) {
      return `📰 **RSS ダイジェスト** (${digest.period})\n\n新しい記事はありませんでした。`;
    }

    let message = `📰 **RSS ダイジェスト** (${digest.period})\n`;
    message += `📊 **${digest.totalArticles}記事** を収集・分析しました\n\n`;

    // Highlights section
    if (digest.highlights.length > 0) {
      message += `✨ **注目記事**\n`;
      for (const highlight of digest.highlights) {
        message += `🔹 **${highlight.title}**\n`;
        message += `   ${highlight.domain} | 関連度: ${Math.round(highlight.relevance * 100)}%\n`;
        message += `   ${highlight.url}\n\n`;
      }
    }

    // Category breakdown
    message += `📚 **カテゴリ別記事数**\n`;
    for (const [category, entries] of Object.entries(digest.categories)) {
      if (entries.length > 0) {
        message += `${this.getCategoryEmoji(category)} ${category}: ${entries.length}記事\n`;
      }
    }

    // Trends
    if (digest.trends.topDomains.length > 0) {
      message += `\n📈 **人気ドメイン**\n`;
      digest.trends.topDomains.slice(0, 5).forEach(domain => {
        message += `🔹 ${domain.domain}: ${domain.count}記事\n`;
      });
    }

    message += `\n⏰ 生成時刻: ${digest.generatedAt.toLocaleString('ja-JP')}`;

    // Use AI to enhance the digest with insights
    const enhancedMessage = await this.enhanceDigestWithAI(message, digest);

    return enhancedMessage;
  }

  /**
   * Send digest to specified channel
   */
  async sendDigest(channelId: string, platform: string, hoursBack: number = 12): Promise<void> {
    try {
      logger.info(`Sending RSS digest to ${platform}:${channelId}`);
      
      const digest = await this.generateDigest(hoursBack);
      const message = await this.formatDigestMessage(digest);

      if (this.sendMessageCallback) {
        await this.sendMessageCallback(channelId, platform, message);
        logger.info(`RSS digest sent successfully to ${platform}:${channelId}`);
      } else {
        logger.warn('No send message callback set for RSS digest');
      }
    } catch (error) {
      logger.error('Error sending RSS digest:', error);
    }
  }

  /**
   * Categorize entry based on content and metadata
   */
  private categorizeEntry(entry: any): string {
    const url = entry.metadata.url as string;
    const title = entry.metadata.title as string || '';
    const domain = entry.metadata.domain as string;

    // AI/Tech related
    if (this.matchesKeywords(title + ' ' + domain, ['ai', 'claude', 'chatgpt', 'llm', 'machine learning', 'deep learning'])) {
      return 'AI・機械学習';
    }

    // Development
    if (this.matchesKeywords(title + ' ' + domain, ['code', 'programming', 'development', 'github', 'typescript', 'javascript', 'react', 'vue'])) {
      return 'プログラミング・開発';
    }

    // Business/Career
    if (this.matchesKeywords(title + ' ' + url, ['career', 'job', 'business', 'startup', 'venture', '転職', '就職', 'キャリア'])) {
      return 'ビジネス・キャリア';
    }

    // Technology general
    if (this.matchesKeywords(title + ' ' + domain, ['tech', 'technology', 'digital', 'web', 'cloud', 'api'])) {
      return 'テクノロジー';
    }

    return 'その他';
  }

  /**
   * Check if text matches any of the keywords
   */
  private matchesKeywords(text: string, keywords: string[]): boolean {
    const lowerText = text.toLowerCase();
    return keywords.some(keyword => lowerText.includes(keyword.toLowerCase()));
  }

  /**
   * Group entries by category
   */
  private groupByCategory(entries: DigestEntry[]): Record<string, DigestEntry[]> {
    const categories: Record<string, DigestEntry[]> = {};
    
    for (const entry of entries) {
      if (!categories[entry.category]) {
        categories[entry.category] = [];
      }
      categories[entry.category].push(entry);
    }

    // Sort entries within each category by relevance
    for (const category of Object.keys(categories)) {
      categories[category].sort((a, b) => b.relevance - a.relevance);
    }

    return categories;
  }

  /**
   * Generate trends analysis
   */
  private generateTrends(entries: DigestEntry[]): RSSDigest['trends'] {
    // Count domains
    const domainCounts = new Map<string, number>();
    for (const entry of entries) {
      domainCounts.set(entry.domain, (domainCounts.get(entry.domain) || 0) + 1);
    }

    const topDomains = Array.from(domainCounts.entries())
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count);

    // Simple topic extraction from titles
    const emergingTopics = this.extractEmergingTopics(entries);

    return {
      topDomains,
      emergingTopics
    };
  }

  /**
   * Extract emerging topics from article titles
   */
  private extractEmergingTopics(entries: DigestEntry[]): string[] {
    const topics = new Map<string, number>();
    
    for (const entry of entries) {
      const words = entry.title.split(/[\s\-_・]+/)
        .filter(word => word.length >= 3)
        .map(word => word.toLowerCase());
      
      for (const word of words) {
        topics.set(word, (topics.get(word) || 0) + 1);
      }
    }

    return Array.from(topics.entries())
      .filter(([word, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([word]) => word);
  }

  /**
   * Get emoji for category
   */
  private getCategoryEmoji(category: string): string {
    const emojiMap: Record<string, string> = {
      'AI・機械学習': '🤖',
      'プログラミング・開発': '💻',
      'ビジネス・キャリア': '💼',
      'テクノロジー': '⚡',
      'その他': '📄'
    };
    return emojiMap[category] || '📄';
  }

  /**
   * Create empty digest for periods with no articles
   */
  private createEmptyDigest(hoursBack: number): RSSDigest {
    return {
      period: `${hoursBack}時間`,
      totalArticles: 0,
      categories: {},
      highlights: [],
      trends: {
        topDomains: [],
        emergingTopics: []
      },
      generatedAt: new Date()
    };
  }

  /**
   * Enhance digest message with AI insights
   */
  private async enhanceDigestWithAI(baseMessage: string, digest: RSSDigest): Promise<string> {
    if (digest.totalArticles === 0) {
      return baseMessage;
    }

    try {
      const analysisPrompt = `以下のRSSダイジェストを分析して、簡潔な洞察やトレンドの解説を1-2文で追加してください。技術的なトレンドや注目すべきポイントがあれば言及してください。

${baseMessage}

洞察:`;

      const response = await this.chatAgent.processMessage({
        role: 'user',
        content: analysisPrompt,
        timestamp: new Date(),
        userId: 'rss-digest',
        channelId: 'internal',
        platform: 'discord'
      });

      if (response.content && response.content.trim()) {
        return baseMessage + '\n\n🔍 **AI分析**\n' + response.content.trim();
      }
    } catch (error) {
      logger.warn('Failed to enhance digest with AI insights:', error);
    }

    return baseMessage;
  }
}