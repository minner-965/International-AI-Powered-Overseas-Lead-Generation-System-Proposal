# SIM外贸获客系统 - 从 Windows 电脑（Docker Desktop）导出迁移包，搬到云服务器。
# 在仓库根目录的 PowerShell 里运行：
#   powershell -ExecutionPolicy Bypass -File scripts\cloud\export-from-windows.ps1
# 参数：
#   -Restart       导出后重新启动电脑上的系统（演练用）。默认保持停止，避免导出后还有新数据写进电脑。
#   -KeepRunning   不停止系统直接导出（只适合演练，导出期间的新数据可能不在包里）。
#   -NoEncrypt     装了 7-Zip 也不加密（不推荐）。
#   -AllDatabases  同一 PostgreSQL 里的其他数据库也导出（默认只导出 .env 的 POSTGRES_DB，系统全部数据都在里面）。
#   -OutDir <目录>  导出包放在哪里，默认是仓库的上一级目录。
# 结果：<上一级目录>\sim-migration-YYYYMMDD-HHmm.7z（有 7-Zip，带密码）或 .zip。
# 包里有：数据库导出（pg_dump 自定义格式）、全部 .env* 设置文件、文件卷（导入导出暂存）、
# 清单 manifest.json（版本、迁移记录、各表行数、每个文件的 SHA-256）。
# 本文件以 UTF-8 BOM 保存，Windows PowerShell 5.1 才能正确读取中文。
param(
  [switch]$Restart,
  [switch]$KeepRunning,
  [switch]$NoEncrypt,
  [switch]$AllDatabases,
  [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Info($text) { Write-Host "   $text" }
function Warn($text) { Write-Host "提示: $text" -ForegroundColor Yellow }
function Fail($text) { Write-Host "错误: $text" -ForegroundColor Red; exit 1 }
trap { Write-Host "错误: $_" -ForegroundColor Red; exit 1 }

# Windows PowerShell 5.1 把原生命令的 stderr 当成终止错误；收集成文本，由调用方检查退出码。
function RunNative([scriptblock]$command) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = (& $command 2>&1 | ForEach-Object { "$_" }) -join "`n" } finally { $ErrorActionPreference = $previous }
  return $out
}
# 运行原生命令，失败就停止。
function Must([scriptblock]$command, [string]$what) {
  $out = RunNative $command
  if ($LASTEXITCODE -ne 0) { Write-Host $out; Fail "$what 失败（退出码 $LASTEXITCODE）" }
  return $out
}
function EnvGet([string]$file, [string]$name) {
  if (-not (Test-Path $file)) { return '' }
  $m = [regex]::Matches((Get-Content $file -Raw), "(?m)^$([regex]::Escape($name))=(.*?)\r?$")
  if ($m.Count -eq 0) { return '' }
  return $m[$m.Count - 1].Groups[1].Value.Trim().Trim('"').Trim("'")
}
function Sha256Hex([string]$path) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant() }
function TextSha256([string]$text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text))
  return (-join ($bytes | ForEach-Object { $_.ToString('x2') }))
}
function WriteUtf8NoBom($path, $text) { [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false)) }
function SecretKeyValid([string]$key) {
  if ($key -match '^[0-9a-fA-F]{64}$') { return $true }
  if (-not $key -or $key -like 'REPLACE_WITH*') { return $false }
  try { return ([Convert]::FromBase64String($key).Length -eq 32) } catch { return $false }
}

# 与 scripts/cloud/lib.sh 相同的查询（只读）。
$RowCountSql = "select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='leadgen' and table_type='BASE TABLE' order by 1"
$LedgerSql = "select case when to_regclass('leadgen.schema_migrations') is null then '|0' else (select coalesce(max(migration_key),'')||'|'||count(*) from leadgen.schema_migrations) end"
$EnvFiles = @('.env', '.env.phase2', '.env.phase7-api', '.env.phase7-outreach', '.env.phase12-manual-outreach')
$AppServices = @('demo-dashboard', 'category-worker', 'outreach-worker', 'data-worker', 'n8n')
$StartServices = @('postgres', 'searxng', 'translate', 'demo-dashboard', 'category-worker', 'outreach-worker', 'data-worker')
$FileVolumes = @('phase7_runtime', 'n8n_data')
$PgImage = 'postgres:17-alpine'
$Project = 'dpv-leadgen'

Step '0/7 检查 / checks'
if (-not (Test-Path 'compose.yaml')) { Fail '请在仓库根目录（有 compose.yaml 的文件夹）运行本脚本。' }
if (-not (Test-Path '.env')) { Fail '找不到 .env：这台电脑还没有用 local-setup.ps1 安装过系统。' }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail '没有找到 Docker。' }
$null = Must { docker info } 'Docker Desktop 没有运行，请先启动它；检查 Docker'
$repo = (Get-Location).Path
$dbName = EnvGet '.env' 'POSTGRES_DB'
$dbUser = EnvGet '.env' 'POSTGRES_USER'
if (-not $dbName -or -not $dbUser) { Fail '.env 里缺少 POSTGRES_DB 或 POSTGRES_USER。' }
$secretKey = EnvGet '.env' 'MERCHANT_SECRET_KEY'
if (-not (SecretKeyValid $secretKey)) { Fail '.env 里的 MERCHANT_SECRET_KEY 为空或格式不对。没有它，商家邮箱密码、二步验证、接口密钥在新服务器上都无法解密。先找回原来的值再导出。' }
$sessionSecret = EnvGet '.env' 'SESSION_SECRET'
if (-not $sessionSecret) { Warn 'SESSION_SECRET 为空：迁移后所有人要重新登录。' }
$parent = if ($OutDir) { $OutDir } else { Split-Path -Parent $repo }
if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
$parent = (Resolve-Path $parent).Path
$name = 'sim-migration-' + (Get-Date -Format 'yyyyMMdd-HHmm')
$bundle = Join-Path $parent $name
if (Test-Path $bundle) { Fail "$bundle 已存在，请一分钟后再运行。" }
foreach ($sub in 'db', 'env', 'volumes', 'config') { New-Item -ItemType Directory -Force (Join-Path $bundle $sub) | Out-Null }
Info "导出到 $bundle"

Step '1/7 停止工作台和后台任务（数据库保持运行）'
if ($KeepRunning) { Warn '按 -KeepRunning 没有停止系统：导出期间的新数据可能不在包里，只适合演练。' }
else {
  $null = RunNative { docker compose stop $AppServices }
  if ($LASTEXITCODE -ne 0) { Fail '停止服务失败。' }
  Info '已停止。商家此时无法登录，这是迁移窗口的开始。'
}
$null = Must { docker compose up -d postgres } '启动数据库'
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  $null = RunNative { docker compose exec -T postgres pg_isready -h 127.0.0.1 -U $dbUser -d $dbName }
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { Fail '数据库没有启动。运行 docker compose logs --tail 50 postgres 查看原因。' }

Step '2/7 导出数据库'
$dbs = New-Object System.Collections.ArrayList
[void]$dbs.Add($dbName)
$extra = Must { docker compose exec -T postgres psql -U $dbUser -d postgres -XAt -c "select datname from pg_database where not datistemplate and datname not in ('postgres','$dbName') order by 1" } '列出数据库'
$others = @(($extra -split "`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($others.Count -gt 0) {
  if ($AllDatabases) { foreach ($o in $others) { [void]$dbs.Add($o) }; Warn ("一并导出其他数据库: " + ($others -join ', ')) }
  else { Warn ("同一数据库服务里还有其他数据库，未导出（需要时加 -AllDatabases）: " + ($others -join ', ')) }
}
$null = Must { docker compose exec -T postgres sh -c 'rm -rf /tmp/sim-export && mkdir -p /tmp/sim-export' } '准备临时目录'
$dbList = New-Object System.Collections.ArrayList
foreach ($d in $dbs) {
  # 先写到容器里再复制出来：PowerShell 5.1 的 > 重定向会把二进制导出文件改坏。
  $null = Must { docker compose exec -T postgres pg_dump -U $dbUser -d $d -Fc --no-owner --no-privileges -f "/tmp/sim-export/$d.dump" } "导出数据库 $d"
  $null = Must { docker compose cp "postgres:/tmp/sim-export/$d.dump" (Join-Path $bundle "db\$d.dump") } "复制 $d.dump"
  $role = if ($d -eq $dbName) { 'main' } else { 'extra' }
  [void]$dbList.Add([ordered]@{ name = $d; file = "db/$d.dump"; role = $role })
  $size = [math]::Round((Get-Item (Join-Path $bundle "db\$d.dump")).Length / 1MB, 1)
  Info "$d -> db/$d.dump ($size MB)"
}
# 角色清单仅供参考（不含密码）；服务器上用自己的数据库用户重建所有对象。
$null = RunNative { docker compose exec -T postgres pg_dumpall -U $dbUser --roles-only --no-role-passwords -f /tmp/sim-export/roles.sql }
if ($LASTEXITCODE -eq 0) { $null = RunNative { docker compose cp postgres:/tmp/sim-export/roles.sql (Join-Path $bundle 'db\roles.sql') } }
$null = RunNative { docker compose exec -T postgres rm -rf /tmp/sim-export }

Step '3/7 统计核对数据（迁移记录、各表行数）'
$countsText = Must { docker compose exec -T postgres psql -U $dbUser -d $dbName -XAt -F '|' -c $RowCountSql } '统计行数'
$rowCounts = [ordered]@{}
foreach ($line in ($countsText -split "`n")) {
  $parts = $line.Trim().Split('|')
  if ($parts.Count -eq 2 -and $parts[0]) { $rowCounts[$parts[0]] = [long]$parts[1] }
}
$ledgerParts = (Must { docker compose exec -T postgres psql -U $dbUser -d $dbName -XAt -c $LedgerSql } '读取迁移记录').Trim().Split('|')
$lastKey = $ledgerParts[0]
$ledgerCount = [int]$ledgerParts[1]
$pgVersion = (Must { docker compose exec -T postgres psql -U $dbUser -d $dbName -XAt -c 'show server_version' } '读取版本').Trim()
Info "数据表 $($rowCounts.Count) 张；迁移记录 $ledgerCount 条，最新 $lastKey；PostgreSQL $pgVersion"
foreach ($t in 'leadgen.merchants', 'leadgen.workspace_users', 'leadgen.companies', 'leadgen.merchant_mailboxes') {
  if ($rowCounts.Contains($t)) { Info ("{0} = {1}" -f $t, $rowCounts[$t]) }
}

Step '4/7 复制设置文件和数据文件'
$envList = New-Object System.Collections.ArrayList
foreach ($f in $EnvFiles) {
  if (Test-Path $f) { Copy-Item -LiteralPath $f -Destination (Join-Path $bundle "env\$f"); [void]$envList.Add($f); Info $f }
}
if (Test-Path 'config\searxng\settings.yml') { Copy-Item 'config\searxng\settings.yml' (Join-Path $bundle 'config\searxng-settings.yml') }
$volList = New-Object System.Collections.ArrayList
foreach ($v in $FileVolumes) {
  $volume = (RunNative { docker volume ls -q --filter "label=com.docker.compose.project=$Project" --filter "label=com.docker.compose.volume=$v" }).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $volume) { continue }
  $volume = ($volume -split "`n")[0].Trim()
  $helper = "sim-export-$v"
  $null = RunNative { docker rm -f $helper }
  $null = Must { docker run --name $helper -v "${volume}:/data:ro" --entrypoint tar $PgImage -czf "/tmp/$v.tgz" -C /data . } "打包卷 $v"
  $null = Must { docker cp "${helper}:/tmp/$v.tgz" (Join-Path $bundle "volumes\$v.tgz") } "复制卷 $v"
  $null = RunNative { docker rm -f $helper }
  [void]$volList.Add($v)
  Info "卷 $v"
}

Step '5/7 写清单和校验值 manifest.json'
$files = New-Object System.Collections.ArrayList
$prefix = $bundle.TrimEnd('\', '/').Length + 1
foreach ($item in (Get-ChildItem -LiteralPath $bundle -Recurse -File -Force | Sort-Object FullName)) {
  $rel = $item.FullName.Substring($prefix).Replace('\', '/')
  [void]$files.Add([ordered]@{ path = $rel; sha256 = (Sha256Hex $item.FullName); bytes = [long]$item.Length })
}
$commit = (RunNative { git rev-parse HEAD }).Trim(); if ($LASTEXITCODE -ne 0) { $commit = '' }
$branch = (RunNative { git rev-parse --abbrev-ref HEAD }).Trim(); if ($LASTEXITCODE -ne 0) { $branch = '' }
$manifest = [ordered]@{
  format = 'sim-migration-bundle/1'
  created_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  source = [ordered]@{ kind = 'windows-docker'; host = $env:COMPUTERNAME; git_commit = $commit; git_branch = $branch }
  postgres = [ordered]@{ server_version = $pgVersion; database = $dbName; user = $dbUser }
  databases = $dbList
  migration = [ordered]@{ last_key = $lastKey; count = $ledgerCount }
  row_counts = $rowCounts
  secrets = [ordered]@{
    merchant_secret_key_fingerprint = (TextSha256 $secretKey).Substring(0, 16)
    session_secret_fingerprint = (TextSha256 $sessionSecret).Substring(0, 16)
  }
  env_files = $envList
  volumes = $volList
  files = $files
}
WriteUtf8NoBom (Join-Path $bundle 'manifest.json') ($manifest | ConvertTo-Json -Depth 6)
Info "$($files.Count) 个文件已记录校验值"

Step '6/7 打包'
$sevenZip = $null
$found = Get-Command 7z -ErrorAction SilentlyContinue
if ($found) { $sevenZip = $found.Source }
else {
  foreach ($p in @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe")) {
    if ($p -and (Test-Path -LiteralPath $p)) { $sevenZip = $p; break }
  }
}
if ($sevenZip -and -not $NoEncrypt) {
  $archive = "$bundle.7z"
  Write-Host '7-Zip 会请你设置压缩包密码（输入两次，不显示）。请记住它，在服务器上解压时要用。' -ForegroundColor Yellow
  # 不带密码值的 -p 让 7-Zip 自己提示输入，密码不出现在命令行里；-mhe=on 连文件名一起加密。
  & $sevenZip a -t7z -mhe=on -p $archive $bundle
  if ($LASTEXITCODE -ne 0) { Fail '7-Zip 打包失败。' }
} else {
  $archive = "$bundle.zip"
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($bundle, $archive, [System.IO.Compression.CompressionLevel]::Optimal, $true)
  Warn '没有加密（未安装 7-Zip 或用了 -NoEncrypt）。想加密：安装 7-Zip（https://www.7-zip.org/）后重新运行本脚本。'
}
Remove-Item -LiteralPath $bundle -Recurse -Force
$archiveSize = [math]::Round((Get-Item $archive).Length / 1MB, 1)
Info "导出包: $archive ($archiveSize MB)"

Step '7/7 完成'
if ($Restart) {
  $null = Must { docker compose up -d $StartServices } '重新启动系统'
  Info '电脑上的系统已重新启动（演练）。正式迁移时不要加 -Restart。'
} elseif (-not $KeepRunning) {
  Info '电脑上的系统保持停止（迁移窗口）。如果要回到电脑上继续用（回滚）：'
  Info ('  docker compose up -d ' + ($StartServices -join ' '))
}
Write-Host @"

重要：导出包里有 .env（MERCHANT_SECRET_KEY、数据库密码、邮箱和接口密钥）。
  - 只用 scp 直接传到服务器，不要用邮件、微信、QQ 或网盘：
      scp "$archive" root@<服务器IP>:/opt/sim/bundles/
  - 导入成功并检查通过后，删除电脑和服务器上的导出包副本。
  - MERCHANT_SECRET_KEY 另外抄一份存进密码管理器；丢了它，商家要重新填写邮箱密码。
"@ -ForegroundColor Yellow
exit 0
