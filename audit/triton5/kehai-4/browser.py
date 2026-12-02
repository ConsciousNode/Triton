import asyncio,sys,time
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome')
        pg=await b.new_page()
        logs=[];pg.on('console',lambda m:logs.append((m.type,m.text[:200])));pg.on('pageerror',lambda e:logs.append(('pageerror',str(e)[:300])))
        t=time.time();await pg.goto('file:///home/claude/t5root/delivery-4/triton5-netbsd.html')
        try:
            await pg.wait_for_function('window.__t5NetbsdReady===true',timeout=120000);print('ready',time.time()-t)
        except Exception as e: print('not ready',str(e)[:100])
        print(await pg.evaluate("document.body.innerText.slice(0,600)"))
        for m in logs[:30]: print(m)
        await b.close()
asyncio.run(main())
