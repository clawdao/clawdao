在windows下开发注意事项
--------------

## 删除初始化数据【清空所有数据】

开发欢迎页面的时候需要，生产环境轻易不要这么做

```powershell
Remove-Item "$env:APPDATA\net.clawdao\clawdao.db"
Remove-Item "$env:APPDATA\net.clawdao\store.bin"
```

## 杀死服务进程

```powershell
Get-Process -Name 'bun','clawdao' -ErrorAction SilentlyContinue | Stop-Process -Force
```