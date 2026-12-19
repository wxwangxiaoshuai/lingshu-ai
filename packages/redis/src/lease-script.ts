// 身份负责释放，修订号负责拒绝延迟续期。绝对时间保证同一请求重投不会延长期限。
export const leaseScript = `
local k,r,h=unpack(KEYS)
local op,id,old,new,untilMs,deadline,limit,task=unpack(ARGV)
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
local target=tonumber(untilMs)
local slot=tonumber(limit)>0
local function forget(member)
  local name=redis.call('HGET',h,member)
  if name and redis.call('HGET',h,name)==member then redis.call('HDEL',h,name) end
  redis.call('HDEL',h,member)
  return redis.call('ZREM',k,member)
end
if op=='release' then
  if slot then
    redis.call('DEL',r)
    return forget(id)
  end
  if string.sub(redis.call('GET',k) or '',1,36)==id then return redis.call('DEL',k) end
  return 0
end
if op~='check' and (now>=tonumber(deadline) or now>=target) then return -1 end
if slot then
  local top=redis.call('ZREVRANGE',k,0,0,'WITHSCORES')[2]
  if top and (not tonumber(top) or tonumber(top)>9007199254680000 or tonumber(top)%1~=0) then return -1 end
  redis.call('HLEN',h)
end
-- 首写前拒绝非规范整数及溢出，防止 Lua 后段错误留下半笔扣减。
local function counter(key)
  local raw=redis.call('GET',key) or '0'
  if raw~='0' and not string.match(raw,'^[1-9]%d*$') then return nil end
  return tonumber(raw)
end
if op=='take' then
  if KEYS[4] then
    local rpm,tpm=counter(KEYS[4]),counter(KEYS[5])
    if not rpm or not tpm then return -1 end
    if rpm>=tonumber(ARGV[9]) then return -2 end
    if tpm+tonumber(ARGV[11])>tonumber(ARGV[10]) then return -3 end
  end
  if slot then
    for _,m in ipairs(redis.call('ZRANGEBYSCORE',k,'-inf',now,'LIMIT',0,128)) do forget(m) end
    local prior=redis.call('HGET',h,task)
    if prior and tonumber(redis.call('ZSCORE',k,prior) or 0)>now then return 0 end
    if redis.call('ZCOUNT',k,'('..now,'+inf')>=tonumber(limit) then return 0 end
    if redis.call('ZSCORE',k,id) then return 0 end
  elseif redis.call('EXISTS',k)==1 then return 0 end
else
  local remaining,version
  if slot then
    remaining=tonumber(redis.call('ZSCORE',k,id) or 0)-now
    version=redis.call('GET',r)
    if task~='' and redis.call('HGET',h,task)~=id then return 0 end
  else
    remaining=redis.call('PTTL',k)
    local value=redis.call('GET',k) or ''
    if string.sub(value,1,36)~=id then return 0 end
    version=string.sub(value,37)
  end
  if remaining<=0 then return 0 end
  if version==new then return remaining end
  if version~=old then return 0 end
  if op=='check' then return remaining end
end
if slot then
  redis.call('ZADD',k,op=='take' and 'NX' or 'XX',target,id)
  if ARGV[12]~='1' then redis.call('SET',r,new,'PXAT',target) end
  if task~='' then redis.call('HSET',h,task,id,id,task) end
  local expiry=tonumber(redis.call('ZREVRANGE',k,0,0,'WITHSCORES')[2])+60000
  for _,key in ipairs({k,h}) do
    if redis.call('PTTL',key)<expiry-now then redis.call('PEXPIREAT',key,expiry) end
  end
else
  redis.call('SET',k,id..new,'PXAT',target)
end
if op=='take' and KEYS[4] then
  if redis.call('INCR',KEYS[4])==1 then redis.call('EXPIRE',KEYS[4],120) end
  if redis.call('INCRBY',KEYS[5],ARGV[11])==tonumber(ARGV[11]) then redis.call('EXPIRE',KEYS[5],120) end
end
return target-now
`;
