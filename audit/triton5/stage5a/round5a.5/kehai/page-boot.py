import asyncio,sys
from playwright.async_api import async_playwright
D='/home/claude/t5a5/delivery-5a/'
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch();pg=await b.new_page(viewport={'width':1280,'height':900});errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    await pg.goto('file:///tmp/tn/triton5-netbsd.html');await pg.wait_for_timeout(1500)
    ins=await pg.query_selector_all('input[type=file]')
    await ins[0].set_input_files(D+'kernel/netbsd');await ins[1].set_input_files(D+'userland/root-min.ffs')
    await pg.click('text=Boot NetBSD')
    for t in range(12):
      await pg.wait_for_timeout(15000)
      txt=await pg.evaluate("document.body.innerText")
      if '# ' in txt.split('root on md0a')[-1] and 'root on md0a' in txt: break
    print('errors',errs);print(txt[-900:])
    await pg.screenshot(path='/tmp/tn_boot.png');await b.close()
asyncio.run(main())
