# ClawDao App Registry API Reference

Base URL: `https://ddn.net/api/v1/apps`

## Endpoints

### Search apps
```
GET /api/v1/apps?q={query}&tag={tag}&kind={kind}&source={official|community}&page={1}&pageSize={20}
```

### Get app detail
```
GET /api/v1/apps/{id}
```

### Download app version
```
GET /api/v1/apps/{id}/versions/{version}/download
```
Returns 302 redirect to actual ZIP download URL.

## Response Format

```json
{
  "code": 0,
  "message": "success",
  "data": {
    "items": [
      {
        "id": "clawdao-video-factory",
        "name": "视频制作工厂",
        "description": "提供抖音视频下载、FFmpeg 音视频处理等能力",
        "tags": ["视频", "音频", "下载"],
        "author": "ClawDao Lab",
        "kind": "node",
        "version": "1.0.0",
        "sourceType": "git",
        "sourceUrl": "https://github.com/clawdao/clawdao-video-factory.git",
        "downloads": 1234
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20
  }
}
```
